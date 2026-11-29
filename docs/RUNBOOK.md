# Runbook operasi — AIS Maritime Intelligence v2

> **English summary.** Operating the platform in production (Helm) and in the local stack.
> **Deploy order**: infrastructure (PostgreSQL bootstrap, NATS ≥ 2.11 with `max_payload` ≥ 4 MB,
> Valkey, S3, secrets) → `auth` → producers of projections (`fleet`, `geo`) → `ais-processor`,
> `telemetry` → consumers (`emission`, `notification`, then `safety`, `surveillance`) → `ais-ingestor`
> → web. **Upgrades** are rolling (`maxUnavailable: 0`); release contracts first, deploy
> **consumers of a new event before its producers** (notification 0.2 before safety/surveillance
> 0.2 for `alert.resolved.v1`), keep migrations additive, and ship a web app that uses new routes
> only after the backend rollout. **Migrations** run at boot under an advisory lock (forward-only;
> roll back by a forward fix or a restore). **Backups**: pgBackRest physical backups with WAL
> archiving and point-in-time recovery; S3 versioning; JetStream streams replicated (R3) and
> rebuildable (`FLEET`/`GEO` by republishing); Valkey holds caches only; keep
> `KEY_ENCRYPTION_SECRET` in the secret manager. **Scaling**: stateless services scale out; the
> exclusive consumers (`ais-processor`, `safety`, `surveillance`) give failover, not throughput —
> split `DETECTORS` over deployments. **Key rotation**: JWT signing keys (`POST /auth/keys/rotate`),
> `KEY_ENCRYPTION_SECRET` (previous + `pnpm rotate:key-secret`), API keys (rotate with a grace period),
> webhook secrets (rotate per channel, no grace period), database passwords (`bootstrap.sql` + rolling
> restart). **Playbooks** for a stalled consumer, an outbox backlog, dead letters and replay, alert
> storms and an AIS ingest outage. **Observability**: the Grafana dashboard, the key metrics and
> recommended alert rules. **MVP cut-over**: [`migration/MONGO_TO_V2.md`](migration/MONGO_TO_V2.md).

Runbook ini merangkum prosedur lintas layanan. Detail per komponen ada di handbook masing-masing
(`services/*/README.md`, bagian _Operations_), [`infra/README.md`](../infra/README.md) dan
[`infra/helm/README.md`](../infra/helm/README.md). Arsitektur: [`ARCHITECTURE.md`](ARCHITECTURE.md);
katalog event dan API: [`EVENTS.md`](EVENTS.md), [`API.md`](API.md).

## Daftar isi

1. [Peta cepat](#peta-cepat--quick-map)
2. [Urutan deployment dan upgrade](#urutan-deployment-dan-upgrade--deployment-order-and-upgrades)
3. [Migrasi skema](#migrasi-skema--schema-migrations)
4. [Backup dan restore](#backup-dan-restore--backups-and-restore)
5. [Skala dan replika](#skala-dan-replika--scaling-and-replicas)
6. [Rotasi kunci](#rotasi-kunci--key-rotation)
7. [Playbook insiden](#playbook-insiden--incident-playbooks)
8. [Observabilitas](#observabilitas--observability)
9. [Cut-over dari MVP](#cut-over-dari-mvp--mvp-cut-over)

## Peta cepat / Quick map

| Komponen      | Port | Dependensi                | Stream yang diproduksi (selain `AUDIT`) | Konsumen durable                                                  |
| ------------- | ---- | ------------------------- | --------------------------------------- | ----------------------------------------------------------------- |
| auth          | 3001 | PostgreSQL, NATS, Valkey  | `NOTIFY`                                | `auth-audit`                                                      |
| fleet         | 3002 | PostgreSQL, NATS, S3      | `FLEET` (outbox)                        | —                                                                 |
| ais-ingestor  | 3003 | NATS                      | `AIS_RAW`                               | —                                                                 |
| ais-processor | 3004 | PostgreSQL, NATS, Valkey  | `AIS_POSITION` (outbox)                 | `ais-processor` (eksklusif), `ais-processor-fleet`                |
| telemetry     | 3005 | PostgreSQL, NATS (+ MQTT) | `FUEL`                                  | `telemetry-fleet` (+ subscription core MQTT)                      |
| emission      | 3006 | PostgreSQL, NATS, Valkey  | `EMISSION`                              | `emission-positions`, `emission-fuel`, `emission-fleet`           |
| surveillance  | 3007 | PostgreSQL, NATS          | `ALERTS`                                | `surveillance-positions` (eksklusif), `-zones`, `-fleet`          |
| notification  | 3008 | PostgreSQL, NATS          | `NOTIFY`                                | `notification-alerts`, `notification-email`, `notification-fleet` |
| geo           | 3009 | PostgreSQL, NATS          | `GEO` (outbox)                          | —                                                                 |
| safety        | 3011 | PostgreSQL, NATS          | `SAFETY`, `ALERTS`                      | `safety-positions` (eksklusif), `-zones`, `-fleet`                |

Setiap layanan dapat menerbitkan `audit.recorded.v1` ke `AUDIT`. Lengkapnya (subject, payload, DLQ per
konsumen): [`EVENTS.md`](EVENTS.md). `/health/ready` memeriksa database, konsumen NATS dan Valkey
bila dipakai, dan menjadi `503` saat shutdown atau saat konsumen macet.

## Urutan deployment dan upgrade / Deployment order and upgrades

### Instalasi pertama

1. **Infrastruktur**: PostgreSQL 17 + TimescaleDB (edisi _community_) + PostGIS, lalu
   [`infra/postgres/bootstrap.sql`](../infra/postgres/bootstrap.sql) dengan kata sandi dari secret
   manager (idempoten; membuat database `aisits`, ekstensi, skema dan role `<schema>_svc`, `tiles_ro`).
   NATS ≥ 2.11 dengan JetStream dan `max_payload` ≥ 4 MB (klaster 3 node, stream R3 di produksi),
   Valkey, bucket S3 `vessel-photos`, Secret Kubernetes (`ais-its-shared`, `ais-its-auth`, … — daftar
   di [Helm README](../infra/helm/README.md#prerequisites)).
2. **auth** lebih dulu: membuat kunci penandatangan dan admin platform (`BOOTSTRAP_ADMIN_*`) pada
   database kosong; layanan lain memverifikasi token dengan JWKS-nya dan mengintrospeksi API key.
3. **Produsen proyeksi**: `fleet` dan `geo` (stream `FLEET`/`GEO` berisi snapshot terakhir per
   entitas). Seed data referensi (`pnpm stack:seed` lokal; di produksi `node dist/seed.js` di dalam container
   fleet, geo dan surveillance — idempoten, lihat README masing-masing).
4. **Pipeline dan telemetri**: `ais-processor`, `telemetry`.
5. **Konsumen**: `emission`, `notification`, kemudian `safety` dan `surveillance`.
6. **`ais-ingestor`** (feed AIS hidup) dan **web**; terakhir buka rute gateway.

Urutan boot tidak wajib secara teknis — konsumen membuat stream sumber yang belum ada sehingga
layanan dapat boot dalam urutan apa pun — tetapi urutan di atas menghindari alert dan proyeksi dari
data yang belum lengkap. Perintah Helm:

```bash
helm dependency build infra/helm/ais-its-platform
helm upgrade --install ais-its infra/helm/ais-its-platform -n ais-its --create-namespace \
  -f infra/helm/ais-its-platform/values-prod.yaml --atomic --timeout 10m
```

### Upgrade

- **Kontrak dulu.** Event, tipe alert dan konsumen baru masuk lewat rilis minor
  `@darmawanweb/ais-its-contracts` (dan kit `@darmawanweb/ais-its-nest` bila perlu), baru layanan.
- **Konsumen sebelum produsen event baru.** Konsumen versi lama meng-_ack_ tipe yang tidak dikenal,
  jadi event yang dipublikasikan sebelum konsumennya siap hilang secara diam-diam. Contoh rilis 0.2:
  deploy `notification` 0.2 **sebelum** `safety`/`surveillance` 0.2 (yang menerbitkan
  `alert.resolved.v1`); resolusi yang terlanjur di-skip harus diselesaikan manual di kotak masuk.
- **Rolling update** (`maxSurge: 1`, `maxUnavailable: 0`): pod baru harus lolos _startup_ dan
  _readiness_ sebelum pod lama berhenti; pod yang berhenti tidur 5 s (`preStopSleepSeconds`), lalu
  shutdown anggun dalam `SHUTDOWN_TIMEOUT_MS` (30 s): konsumen berhenti, pin eksklusif dilepas,
  resolusi alert yang tertunda diterbitkan, NATS di-_drain_.
- **Versi campuran**: selama rollout, replika lama menjawab rute/parameter baru dengan `400`/`404`.
  Deploy web app yang memakai rute baru **setelah** rollout backend selesai.
- **Kasus khusus 0.1.0 → 0.2.0**: emission perlu `Recreate` sekali (replika 0.1.0 gagal setelah
  migrasi `0004`/`0005`; startup probe 30 menit); notification: biarkan `WEBHOOK_SIGNING_SECRET`
  terpasang sampai tidak ada replika 0.1; prosedur lengkap di
  [Helm README — Upgrading from the 0.1.0 release](../infra/helm/README.md#upgrading-from-the-010-release)
  (`values-upgrade-from-0.1.0-step1.yaml`).
- **Rollback**: `helm rollback` aman selama migrasi rilis baru bersifat aditif (rilis lama tetap
  berjalan di atas skema yang diperluas). Migrasi tidak pernah dibatalkan otomatis.

## Migrasi skema / Schema migrations

- File SQL _forward-only_ `migrations/NNNN_*.sql` per layanan, diterapkan saat boot
  (`DB_MIGRATE_ON_BOOT=true`, default) oleh migrator kit di bawah _advisory lock_, dicatat di
  `<schema>.schema_migrations` dengan checksum. Checksum berubah pada file yang sudah diterapkan =
  layanan menolak start: jangan pernah mengedit migrasi yang sudah dirilis.
- Dengan `DB_MIGRATE_ON_BOOT=false`, jalankan `node dist/migrate.js` (atau `pnpm migrate`) dari image
  baru sebelum rollout (ais-pipeline menolak boot dengan `OutboxConfigError` bila `0004` belum ada).
- Connection pooler wajib mode _session_ untuk migrator (advisory lock).
- Migrasi panjang menunda readiness: startup probe 3 menit (36 × 5 s), emission 30 menit.
- Pemeriksaan: `SELECT version, name, applied_at FROM <schema>.schema_migrations ORDER BY version;`

## Backup dan restore / Backups and restore

### PostgreSQL / TimescaleDB

- **Backup fisik** dengan pgBackRest (ada di image `timescaledb-ha`) ke repositori S3 terenkripsi:
  WAL archiving (`archive_command = 'pgbackrest --stanza=aisits archive-push %p'`), full mingguan +
  differential harian, `repo1-retention-full=4`, `repo1-cipher-type=aes-256-cbc`.
- **Point-in-time recovery**: `pgbackrest --stanza=aisits restore --type=time --target="<waktu UTC>"`
  ke klaster baru; uji restore ke klaster scratch secara terjadwal.
- Utamakan backup fisik untuk TimescaleDB; _logical dump_ butuh `timescaledb_pre_restore()` /
  `timescaledb_post_restore()` dan versi ekstensi yang sama.
- **Setelah restore**: jalankan ulang `bootstrap.sql` (role dan kata sandi), start layanan (migrasi
  yang hilang diterapkan ulang), lalu sinkronkan proyeksi bila stream lebih baru dari database
  (lihat NATS di bawah). Data turunan: `CALL refresh_continuous_aggregate(...)` untuk rentang yang
  terdampak bila perlu.

### Object storage (S3)

Bucket `vessel-photos` privat dengan _versioning_ + _lifecycle_ dan enkripsi sisi server; replikasi
lintas region bila diperlukan. Restore = mengembalikan versi objek; kunci objek ada di
`fleet.vessels.photo_key`.

### NATS JetStream

- Produksi: klaster 3 node, stream dengan 3 replika — kehilangan satu node tidak kehilangan data.
- Backup snapshot stream dengan CLI `nats` (image `natsio/nats-box`):
  `nats stream backup <STREAM> /backup/<STREAM>` dan `nats stream restore /backup/<STREAM>`.
  Prioritas: `ALERTS` (90 hari, sumber kotak masuk bila notification perlu memutar ulang), `AUDIT`,
  `DLQ`. `AIS_RAW`/`AIS_POSITION` bersifat sementara (24 jam / 7 hari) dan sudah tersimpan di
  PostgreSQL.
- **Stream proyeksi dapat dibangun ulang** dari database pemiliknya: `FLEET` — restart satu replika
  fleet dengan `FLEET_REPUBLISH_ON_BOOT=true` (atau `POST /api/v2/vessels/{id}/republish`); `GEO` —
  `POST /api/v2/zones/republish` (super_admin). Konsumen proyeksi (durable `*-fleet`, `*-zones`)
  menerima snapshot terbaru dan idempoten.
- Bila data JetStream hilang total, layanan membuat ulang stream dan konsumen saat boot; lakukan
  republish di atas, lalu pantau `aisits_events_consumed_total`.

### Valkey dan rahasia

Valkey hanya berisi cache, jendela throttling dan posisi AIS terakhir (dibangun ulang dari
database): tidak perlu backup, utamakan ketersediaan. **`KEY_ENCRYPTION_SECRET` wajib dicadangkan**
di secret manager: tanpanya kunci penandatangan dan rahasia MFA yang tersimpan tidak bisa dibuka.

## Skala dan replika / Scaling and replicas

| Komponen                            | Model                                                                                                                                            |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| auth, fleet, geo, telemetry         | stateless; HPA 2–6 di `values-prod.yaml`; relay outbox per-key berjalan di setiap replika                                                        |
| emission                            | banyak replika (durable bersama, advisory lock per kapal); 2 di produksi                                                                         |
| notification                        | banyak replika; durable dan worker pengiriman berbagi kerja; push alert ke semua replika lewat fan-out; cookie _sticky_ hanya untuk long polling |
| ais-processor, safety, surveillance | **konsumen eksklusif**: satu replika aktif, sisanya _hot standby_ (failover, bukan throughput); 2 di produksi                                    |
| ais-ingestor                        | stateless; dengan URL feed upstream jalankan **satu** replika per akun upstream (render Helm gagal bila lebih)                                   |
| web, martin                         | stateless                                                                                                                                        |

- **Failover eksklusif**: shutdown anggun menyerahkan pin seketika; instance aktif yang crash atau
  beku digantikan setelah _pinned TTL_ (30 s) — posisi menunggu di durable, tidak hilang. Log
  instance baru: `… is active (pin …)`; metrik `aisits_events_consumer_activations_total`.
- **Beban detektor**: pecah detektor ke beberapa deployment dengan `DETECTORS` (mis. `ews` dan
  `collision`), masing-masing punya durable dan replikanya sendiri; samakan nilai `COLLISION_*` di
  semua deployment (README safety, "Deployment: one deployment per detector").
- **PodDisruptionBudget** `maxUnavailable: 1` dirender bila lebih dari satu replika mungkin berjalan.
- **PostgreSQL**: ukur `max_connections` ≥ Σ `DATABASE_POOL_MAX` semua replika.

## Rotasi kunci / Key rotation

| Rahasia                                         | Prosedur                                                                                                                                                                                                                                                                             | Dampak                                                                       |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| Kunci penandatangan JWT                         | `POST /api/v2/auth/keys/rotate` sebagai super_admin: kunci aktif menjadi _retiring_, kunci baru menandatangani; layanan mengambil JWKS baru saat refresh atau pada `kid` tak dikenal                                                                                                 | tanpa downtime; kunci lama keluar dari JWKS ±16 menit kemudian               |
| `KEY_ENCRYPTION_SECRET`                         | (1) deploy semua replika auth dengan rahasia baru sebagai `KEY_ENCRYPTION_SECRET` dan yang lama sebagai `KEY_ENCRYPTION_SECRET_PREVIOUS`; (2) `pnpm rotate:key-secret` (satu transaksi, idempoten); (3) hapus `_PREVIOUS` dan deploy ulang. Setelah kebocoran, rotasi juga kunci JWT | tanpa downtime                                                               |
| API key (pusher, perangkat, mitra)              | `POST /api/v2/api-keys/{id}/rotate` dengan masa tenggang (`gracePeriodMin`): rahasia lama tetap berlaku sampai `previousKeyExpiresAt`; pantau `aisits_auth_api_key_introspections_total{outcome="active_previous"}` sampai nol; cabut dengan `DELETE /api/v2/api-keys/{id}`          | layanan lain bisa menerima rahasia lama hingga 60 s lagi (cache introspeksi) |
| Rahasia webhook per channel                     | `POST /api/v2/alert-rules/{id}/channels/{index}/rotate-secret`; penerima memilih rahasia berdasarkan `X-AIS-ITS-Key-Id`                                                                                                                                                              | **tanpa masa tenggang**: rahasia lama berhenti menandatangani seketika       |
| `WEBHOOK_SIGNING_SECRET` (deployment)           | hanya untuk channel dari sebelum 0.2.0 (key id `deployment`); rotasi rahasia channel tersebut lalu hapus variabelnya setelah tidak ada replika 0.1                                                                                                                                   | —                                                                            |
| Kata sandi role database                        | jalankan `bootstrap.sql` dengan kata sandi baru, perbarui Secret `DATABASE_URL`, lalu rolling restart layanan terkait                                                                                                                                                                | koneksi lama tetap hidup sampai restart                                      |
| `INTERNAL_TOKEN`                                | satu nilai bersama (`X-Internal-Token`) tanpa nilai sebelumnya: ganti Secret `ais-its-shared` lalu restart semua layanan dalam satu jendela pemeliharaan singkat                                                                                                                     | introspeksi API key gagal sementara selama nilai berbeda antar replika       |
| `TELEGRAM_BOT_TOKEN`, `SMTP_URL`, kredensial S3 | ganti Secret, rolling restart notification / fleet                                                                                                                                                                                                                                   | pengiriman yang gagal diulang dengan backoff                                 |

## Playbook insiden / Incident playbooks

Alat bantu: CLI `nats` (`nats-box`), `psql` sebagai role layanan, Grafana, log JSON
(`kubectl logs` / `pnpm stack:logs -- <service>`), monitoring NATS (`:8222/jsz`).

### Konsumen macet / Consumer stalled

**Gejala**: `/health/ready` sebuah layanan `503` karena konsumen; panel _Consumed / s by consumer_
datar; `nats consumer info <STREAM> <durable>` menunjukkan `Num Pending` naik.

1. Identifikasi durable dan stream di [`EVENTS.md`](EVENTS.md); periksa log layanan (`Handler failed`,
   `retrying in … ms`, error database yang disanitasi dengan SQLSTATE).
2. **Konsumen eksklusif**: pastikan ada instance aktif (`aisits_events_consumer_activations_total`,
   log `is active (pin …)`). Instance yang crash diganti setelah TTL 30 s; instance beku (event loop
   terblokir) berhenti bertindak aktif setelah setengah TTL. Bila tidak ada yang aktif, restart pod
   satu per satu (jangan sekaligus).
3. **Dependensi**: database (pool habis, lock, `57014` timeout), Valkey, layanan auth (introspeksi).
   Perbaiki penyebab; pesan yang gagal di-_nak_ dengan backoff dan masuk DLQ setelah 10 kali.
4. Lag besar setelah pemulihan: biarkan mengejar; untuk `ais-processor` pantau
   `aisits_ais_ingest_lag_seconds` dan `aisits_ais_write_batch_duration_seconds`.

### Backlog outbox / Outbox backlog

**Gejala**: `aisits_outbox_pending` dan `aisits_outbox_oldest_pending_seconds` naik; proyeksi di
layanan lain tertinggal; log `Publishing N outbox row(s) failed, their entity keys wait for a retry`.

1. Biasanya NATS tidak dapat dijangkau atau menolak publish (`aisits_outbox_relayed_total{outcome="failed"}`).
   Hanya kunci entitas yang gagal yang menunggu (`next_attempt_at`, backoff); yang lain tetap mengalir.
   Setelah NATS pulih, relay di setiap replika mengejar sendiri.
2. **Baris parkir** (`aisits_outbox_failed_rows` > 0) tidak pernah dicoba lagi: payload tidak valid,
   subject salah, atau melebihi `max_payload`:
   ```sql
   SELECT id, type, entity_key, attempts, last_error, failed_at
     FROM <schema>.outbox WHERE failed_at IS NOT NULL ORDER BY failed_at DESC LIMIT 50;
   ```
   Perbaiki penyebab (mis. naikkan `max_payload` NATS ke ≥ 4 MB), lalu terbitkan ulang entitasnya
   (fleet/geo: republish; ais-processor: posisi berikutnya). Jangan mengedit payload secara manual.
3. Telemetri memakai antrean publikasi sendiri: `aisits_telemetry_unpublished_readings`,
   `aisits_telemetry_oldest_unpublished_seconds` (relay setelah `TELEMETRY_RELAY_AFTER_S`).

### Dead letter dan replay / Dead letters and replay

Setelah `max_deliver` (10) kegagalan — atau seketika untuk `DeadLetterError` — pesan disalin tanpa
diubah ke `dlq.<stream>.<consumer>` (stream `DLQ`, 14 hari) dengan header `Ais-Its-Dlq-Stream`,
`Ais-Its-Dlq-Subject`, `Ais-Its-Dlq-Stream-Sequence`, `Ais-Its-Dlq-Delivery-Count`,
`Ais-Its-Dlq-Error`, `Ais-Its-Dlq-Error-Name`, `Ais-Its-Dlq-Failed-At`, `Ais-Its-Dlq-Service`.

```bash
nats stream info DLQ                                   # jumlah per subject
nats stream subjects DLQ                               # dlq.<stream>.<consumer> yang terisi
nats stream view DLQ --subject 'dlq.ALERTS.notification-alerts'   # isi + header
```

1. Baca `Ais-Its-Dlq-Error(-Name)`; perbaiki penyebabnya dulu (rilis perbaikan, data referensi,
   ketersediaan database).
2. **Replay**: tidak ada replayer DLQ otomatis. Terbitkan ulang body asli ke subject aslinya
   (`Ais-Its-Dlq-Subject`), mis. `nats pub '<subject asli>' "$(cat envelope.json)"` per pesan. Pesan
   itu sampai ke **semua** konsumen stream tersebut — aman karena handler idempoten (dedup id event
   atau kunci natural); jendela dedup `Nats-Msg-Id` hanya 2 menit. Pesan `DeadLetterError` (tidak akan
   pernah bisa diproses, mis. audit yang tidak dapat disimpan) jangan di-replay.
3. Setelah replay berhasil, bersihkan subject DLQ: `nats stream purge DLQ --subject 'dlq.<stream>.<consumer>'`.
4. **Hitung ulang data turunan** dari rentang stream (bukan DLQ): emission
   `POST /api/v2/cii/vessels/{mmsi}/recompute?from&to` (super_admin, memutar ulang `AIS_POSITION`
   ≤ 7 hari dengan `StreamReplayer`; status di `GET /api/v2/cii/recompute-jobs`).
5. Kasus khusus notification: resolusi yang menunggu raise-nya hanya selama retry-nya (±4 menit);
   raise yang di-replay belakangan membuka alert yang tetap terbuka → selesaikan manual
   (`POST /api/v2/alerts/{id}/resolve`).

### Badai alert / Alert storms

**Gejala**: lonjakan `aisits_detector_alerts_total{detector,severity}`,
`aisits_alerts_ingested_total{outcome="raised"}`, antrean pengiriman (`deliveries` `pending`),
e-mail/Telegram/webhook membanjir.

1. Temukan detektor dan pola: panel _Alerts raised / min by detector and severity_;
   `GET /api/v2/alerts/summary`, `GET /api/v2/alerts/stats/series`.
2. Penyebab umum: zona salah (geofence `alertOnEnter` pada area luas, buffer pipa terlalu besar) →
   perbaiki lewat `PATCH /api/v2/zones/{id}` (detektor menerima snapshot GEO baru); feed AIS
   bermasalah (posisi meloncat, timestamp) → lihat _ingest outage_; ambang terlalu sensitif.
3. Redam: atur ambang per detektor (`EWS_*`, `COLLISION_*`, `DARK_GAP_MIN`, `ANOMALY_MIN_POSITIONS`, …)
   dan rolling restart; nonaktifkan sementara satu detektor dengan menghapusnya dari `DETECTORS`;
   di sisi pengiriman, naikkan `quietMinutes` atau nonaktifkan aturan alert
   (`PATCH /api/v2/alert-rules/{id}`).
4. Alert dengan `dedupKey` yang sama digabung (`occurrences++`) selama terbuka, dan detektor menahan
   resolusi selama _cooldown_ — kedipan (_flapping_) diredam di sumbernya. Setelah badai, selesaikan
   alert palsu secara massal lewat UI/REST.

### Gangguan ingest AIS / AIS ingest outage

**Gejala**: `activeVessels` turun (`GET /api/v2/ais/stats`), peta beku, panel _AIS ingest_ datar.

1. `GET /api/v2/ingest/status` (super_admin): status tiap feed, `lastError`, laju per menit;
   `aisits_ais_upstream_connected{source}`, `aisits_ais_upstream_reconnects_total`.
2. **Upstream terputus**: ingestor menyambung ulang dengan backoff; periksa URL/token
   (`AIS_*_URL`, `AIS_UPSTREAM_TOKEN`) dan jaringan keluar. Laporan upstream bersifat _fire-and-forget_:
   yang datang saat NATS mati hilang (tidak ada replay dari upstream).
3. **Ditolak**: `aisits_ais_rejections_total{code}` (`FUTURE_TIMESTAMP`, `STALE_TIMESTAMP`,
   `INVALID_MMSI`, …); banyak `out_of_order` → periksa `aisits_ais_utc_second_lag_seconds` dan
   `AIS_UTC_MODE`.
4. **Terhubung tetapi tidak terbit**: `aisits_ais_messages_total{outcome="dropped"}` dan
   `aisits_ais_publish_pending` → NATS tidak meng-_ack_.
5. **Pusher ditolak `SERVICE_UNAVAILABLE`**: introspeksi auth mati lebih lama dari
   `INGEST_SOCKET_AUTH_GRACE_S` → pulihkan auth.
6. **Processor**: lag (`aisits_ais_ingest_lag_seconds`, `nats consumer info AIS_RAW ais-processor`),
   pesan di `dlq.AIS_RAW.ais-processor` (database/Valkey mati) → perbaiki lalu replay.

## Observabilitas / Observability

- **Grafana** (lokal http://localhost:3000): dashboard _AIS Maritime Intelligence overview_
  ([JSON](../infra/observability/grafana/dashboards/aisits-overview.json)) — status scrape, HTTP RED,
  event NATS, ingest AIS, detektor, realtime/notifikasi/emisi, gateway. Traces di Tempo (OTLP),
  log di Loki.
- **Monitoring NATS**: `:8222/jsz` (stream, konsumen, pending), `/healthz?js-enabled-only=true`.

### Metrik kunci / Key metrics

| Sinyal                | Metrik                                                                                                                                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ketersediaan          | `up{job=<service>}`, readiness `/health/ready`                                                                                                                                              |
| HTTP                  | `aisits_http_requests_total{status_code}`, `aisits_http_request_duration_seconds`                                                                                                           |
| Konsumsi event        | `aisits_events_consumed_total{stream,consumer,outcome}` (`ack`, `nak`, `dead_letter`, `invalid`, `term`, `skipped`), `aisits_event_handler_duration_seconds`, `aisits_events_invalid_total` |
| Failover              | `aisits_events_consumer_activations_total{consumer}`, `aisits_detector_activations_total{outcome}`                                                                                          |
| Outbox                | `aisits_outbox_pending`, `aisits_outbox_oldest_pending_seconds`, `aisits_outbox_retrying_rows`, `aisits_outbox_failed_rows`                                                                 |
| AIS                   | `aisits_ais_messages_total{source,outcome}`, `aisits_ais_ingest_lag_seconds`, `aisits_ais_upstream_connected`                                                                               |
| Detektor              | `aisits_detector_evaluations_total`, `aisits_detector_alerts_total{detector,severity}`, `aisits_detector_duration_seconds`, `aisits_detector_alert_resolutions_total`                       |
| Notifikasi & realtime | `aisits_notifications_sent_total{channel,outcome}`, `aisits_alert_resolutions_total{outcome}`, `aisits_ws_connections`                                                                      |
| Auth                  | `aisits_auth_logins_total{outcome}`, `aisits_auth_token_refreshes_total{outcome="reuse_detected"}`                                                                                          |
| Telemetri             | `aisits_telemetry_unpublished_readings`, `aisits_telemetry_oldest_unpublished_seconds`                                                                                                      |

### Aturan alert yang disarankan / Recommended alert rules

Belum ada aturan alert yang diprovisikan di repositori; ekspresi berikut adalah titik awal untuk
Prometheus/Grafana (sesuaikan ambangnya dengan beban nyata):

| Alert                    | Ekspresi PromQL                                                                                                                        | Untuk |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| Layanan tidak ter-scrape | `up{job=~"auth\|fleet\|ais-.*\|telemetry\|emission\|geo\|safety\|surveillance\|notification"} == 0`                                    | 2 m   |
| Rasio 5xx tinggi         | `sum by (job) (rate(aisits_http_requests_total{status_code=~"5.."}[5m])) / sum by (job) (rate(aisits_http_requests_total[5m])) > 0.05` | 10 m  |
| Dead letter baru         | `sum by (consumer) (increase(aisits_events_consumed_total{outcome="dead_letter"}[15m])) > 0`                                           | 0 m   |
| Konsumsi berhenti        | `sum by (consumer) (rate(aisits_events_consumed_total{consumer=~"ais-processor\|safety-positions\|surveillance-positions"}[5m])) == 0` | 10 m  |
| Backlog outbox           | `max by (job) (aisits_outbox_oldest_pending_seconds) > 300`                                                                            | 5 m   |
| Baris outbox parkir      | `max by (job) (aisits_outbox_failed_rows) > 0`                                                                                         | 0 m   |
| Lag ingest AIS           | `histogram_quantile(0.95, sum by (le) (rate(aisits_ais_ingest_lag_seconds_bucket[5m]))) > 60`                                          | 10 m  |
| Feed upstream putus      | `aisits_ais_upstream_connected == 0`                                                                                                   | 5 m   |
| Lonjakan alert           | `sum by (detector) (increase(aisits_detector_alerts_total[10m])) > 100`                                                                | 0 m   |
| Pengiriman gagal         | `sum by (channel) (increase(aisits_notifications_sent_total{outcome="failed"}[15m])) > 0`                                              | 0 m   |
| Reuse refresh token      | `increase(aisits_auth_token_refreshes_total{outcome="reuse_detected"}[15m]) > 0`                                                       | 0 m   |

## Cut-over dari MVP / MVP cut-over

MVP (`ais-its-mvp-api`, `/api/v1` di belakang `forwardAuth`) tetap berjalan **read-only** sampai
data MongoDB dipindahkan dan disetujui pemilik data. Urutannya: pra-pemeriksaan → backup MongoDB dan
snapshot PostgreSQL → aktifkan role `mongo_migrator` → `plan` dan review → MVP read-only (feed AIS
MVP dimatikan, ingestor v2 tersambung) → `run` → `verify` (harus exit 0) → pemeriksaan pasca-migrasi
(refresh `positions_1m`, proyeksi FLEET, uji petik di aplikasi web) → nonaktifkan `mongo_migrator` →
setelah sign-off matikan profil/komponen `legacy`. Rollback utama: restore snapshot PostgreSQL yang
diambil tepat sebelum `run`.

Runbook lengkap: [`migration/MONGO_TO_V2.md`](migration/MONGO_TO_V2.md); alat:
[`tools/mongo-migrator`](../tools/mongo-migrator/README.md); keputusan:
[ADR-0011](adr/0011-mongodb-migration-strategy.md).
