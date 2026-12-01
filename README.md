# AIS Maritime Intelligence

**Platform intelijen maritim berbasis AIS** — pelacakan kapal, analitik emisi CII/SEEMP, keselamatan
navigasi, pengawasan aktivitas ilegal, serta alert dan notifikasi real-time, dengan setiap rumus
tertelusur ke sumbernya.

**AIS-based maritime intelligence platform** — vessel tracking, CII/SEEMP emission analytics,
navigational safety, illegal-activity surveillance, and realtime alerts and notifications, with every
formula traceable to its source.

> Repositori pusat `ais-its-platform` (sebelumnya `ais-its-cii-seemp`) · versi platform **2.0.0** ·
> spesifikasi normatif [`docs/PLATFORM_SPEC.md`](docs/PLATFORM_SPEC.md) ·
> [CHANGELOG](CHANGELOG.md)

![Dashboard armada AIS Maritime Intelligence (tema gelap, bahasa Inggris)](e2e/ui/screenshots/i18n-en-dark-dashboard.png)

**Daftar isi / Contents:** [Apa ini?](#apa-ini--what-is-it) ·
[Fitur](#fitur--features) · [Arsitektur](#arsitektur--architecture) ·
[Repositori](#repositori--repositories) · [Mulai cepat](#mulai-cepat--quick-start) ·
[Mode stack](#mode-stack--stack-mode) · [Dokumentasi](#dokumentasi--documentation) ·
[Metodologi](#metodologi--referensi--methodology--references) ·
[Migrasi MongoDB](#migrasi-data-mvp--mvp-data-migration) ·
[Kontribusi](#kontribusi--contributing) · [Lisensi](#lisensi--license)

## Apa ini? / What is it?

**Bahasa Indonesia.** AIS Maritime Intelligence (v2) adalah penerus MVP AIS-ITS-CII-SEEMP yang dibangun
untuk tesis Vibra Dananjaya. MVP (Express + MongoDB, satu frontend React) menghitung _Carbon Intensity
Indicator_ (CII) IMO dari pergerakan kapal dan merekomendasikan langkah SEEMP, ditambah fitur
keselamatan dan pengawasan di peramban. v2 membangunnya ulang sebagai layanan-layanan berbasis event
di atas PostgreSQL + TimescaleDB + PostGIS dan NATS JetStream, dengan login, peran, multi-tenant, alert
yang persisten, dan detektor yang berjalan terus-menerus di server. Platform ini dirancang untuk
tumbuh: analitik baru (risiko kandas, jangkar terseret, _spoofing_, …) ditambahkan sebagai detektor
tanpa menyentuh pipeline AIS.

**English.** AIS Maritime Intelligence (v2) succeeds the AIS-ITS-CII-SEEMP MVP built for Vibra
Dananjaya's thesis. The MVP (Express + MongoDB and one React frontend) computed the IMO Carbon
Intensity Indicator (CII) from vessel movements and recommended SEEMP measures, with safety and
surveillance features in the browser. v2 rebuilds it as event-driven services on PostgreSQL +
TimescaleDB + PostGIS and NATS JetStream, with sign-in, roles, multi-tenancy, persisted alerts and
detectors that run continuously on the server. It is built to grow: new analytics (grounding risk,
anchor dragging, spoofing, …) are added as detectors without touching the AIS pipeline.

## Fitur / Features

| Domain                                          | Bahasa Indonesia                                                                                                                                                                                                                                                                    | English                                                                                                                                                                                                                                                                         |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Pelacakan kapal / Vessel tracking**           | Ingest AIS dari feed upstream primary (seluruh Indonesia), _pusher_ Socket.IO dan REST dengan API key; normalisasi, filter duplikat, prediksi status navigasi dan jarak ke pantai; peta live (MapLibre + deck.gl) dengan pembaruan per detik lewat WebSocket, jejak dan statistik lalu lintas. | AIS ingest from the primary upstream feed (all of Indonesia), Socket.IO pushers and REST with API keys; normalization, duplicate filter, predicted navigational status and coast distance; live map (MapLibre + deck.gl) updated every second over WebSocket, tracks and traffic statistics. |
| **Emisi CII & SEEMP / CII & SEEMP**             | Bahan bakar dan CO2 per segmen pelayaran (telemetri → rumus pertama → Holtrop–Mennen dengan koreksi cuaca Open-Meteo), CII _attained/required_, rating dan nilai A–E per tahun kalender, faktor reduksi Z, 12 langkah SEEMP, simulasi _what-if_, ringkasan gaya IMO DCS.            | Fuel and CO2 per voyage segment (telemetry → first formula → Holtrop–Mennen with the Open-Meteo weather correction), attained/required CII, rating and grade A–E per calendar year, reduction factors Z, the 12 SEEMP measures, what-if simulation, IMO DCS-style summaries.    |
| **Keselamatan navigasi / Navigational safety**  | _Early Warning System_ pipa bawah laut (kapal diprediksi berlabuh jangkar < 1 750 m peringatan, < 500 m bahaya) dan risiko tubrukan dari CPA/TCPA antar pasangan kapal.                                                                                                             | Subsea pipeline Early Warning System (vessel predicted at anchor within 1 750 m warning, 500 m danger) and collision risk from CPA/TCPA between vessel pairs.                                                                                                                   |
| **Pengawasan / Surveillance**                   | Transhipment ilegal, kapal gelap (_dark vessel_, celah AIS), anomali status navigasi, pelanggaran zona (_geofence_), pola _loitering_ penangkapan ikan ilegal dan heatmap historis.                                                                                                 | Illegal transhipment, dark vessels (AIS gaps), navigational status anomalies, zone violations (geofences), illegal-fishing loitering and the historical heatmap.                                                                                                                |
| **Alert & notifikasi / Alerts & notifications** | Kotak masuk alert dengan penggabungan berdasarkan `dedupKey`, resolusi otomatis oleh detektor, aturan alert per organisasi (tipe, domain, severitas, kapal, zona), pengiriman e-mail, Telegram dan webhook bertanda tangan HMAC, push real-time.                                    | Alert inbox with merging by `dedupKey`, automatic resolution by the detectors, per-organization alert rules (type, domain, severity, vessel, zone), delivery by e-mail, Telegram and HMAC-signed webhooks, realtime pushes.                                                     |
| **Zona / Zones**                                | Registri zona dan geofence (pipa, area transhipment, daerah penangkapan ikan, kawasan konservasi, area terlarang, area labuh, pelabuhan, jalur TSS, perairan dangkal, zona kustom) global atau milik organisasi, divalidasi PostGIS, juga sebagai _vector tiles_.                   | Registry of global or organization-owned zones and geofences (pipelines, transhipment areas, fishing grounds, marine protected areas, restricted areas, anchorages, ports, TSS lanes, shallow water, custom zones), validated with PostGIS, also served as vector tiles.        |
| **Identitas & tenant / Identity & tenancy**     | Organisasi, lima peran (`super_admin`, `org_admin`, `fleet_manager`, `authority`, `viewer`), izin per rute, MFA TOTP, API key untuk mesin, log audit terpusat.                                                                                                                      | Organizations, five roles (`super_admin`, `org_admin`, `fleet_manager`, `authority`, `viewer`), per-route permissions, TOTP MFA, API keys for machines, a central audit log.                                                                                                    |
| **Metodologi / Methodology**                    | Setiap rumus, konstanta, ambang dan aturan punya id metode dan referensi; halaman "Metodologi & Referensi" serta popover "ⓘ Sumber" di aplikasi web.                                                                                                                                | Every formula, constant, threshold and rule has a method id and references; a "Methodology & References" page and "ⓘ Source" popovers in the web app.                                                                                                                           |

Aplikasi web dwibahasa (Indonesia/Inggris) dengan tema terang dan gelap; menu **Operasi**,
**Keselamatan**, **Pengawasan**, **Armada**, **Pengaturan** dan **Pengetahuan**. / The web app is
bilingual (Indonesian/English) with light and dark themes.

## Arsitektur / Architecture

**Bahasa Indonesia.** Sembilan layanan NestJS (sepuluh proses) berkomunikasi lewat NATS JetStream;
setiap layanan memiliki skema PostgreSQL sendiri dan menerbitkan event melalui _transactional outbox_.
Gateway Traefik merutekan `/api/v2/*` berdasarkan path; aplikasi web menerima pembaruan real-time
dari layanan notifikasi lewat Socket.IO (`/ws`). Rincian: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

**English.** Nine NestJS services (ten processes) talk over NATS JetStream; each owns its PostgreSQL
schema and publishes through a transactional outbox. The Traefik gateway routes `/api/v2/*` by path;
the web app receives realtime updates from the notification service over Socket.IO (`/ws`). Details:
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md), decisions: [`docs/adr/`](docs/adr/README.md).

Panah antarlayanan adalah stream NATS JetStream; setiap layanan memiliki skema PostgreSQL sendiri dan
semua REST `/api/v2/*` melewati gateway. / Arrows between services are NATS JetStream streams; every
service owns a PostgreSQL schema and all REST `/api/v2/*` traffic passes the gateway.

```mermaid
flowchart LR
  subgraph sources["Sources"]
    feeds["AIS feed<br/>primary (all of Indonesia)"]
    pushers["AIS pushers<br/>Socket.IO / REST, API key"]
    meters["Fuel meters<br/>MQTT / REST"]
  end
  subgraph pipeline["AIS pipeline"]
    ingestor["ais-ingestor"]
    processor["ais-processor"]
  end
  subgraph master["Identity and master data"]
    auth["auth<br/>identity, JWKS, API keys"]
    fleet["fleet<br/>vessels"]
    geo["geo<br/>zones"]
    telemetry["telemetry<br/>fuel readings"]
  end
  subgraph analytics["Analytics"]
    safety["safety<br/>EWS, collision risk"]
    surveillance["surveillance<br/>transhipment, dark vessels,<br/>anomaly, geofence, fishing"]
    emission["emission<br/>CII, SEEMP"]
  end
  notification["notification<br/>inbox, rules, e-mail,<br/>Telegram, webhooks"]
  gw["Traefik gateway<br/>/api/v2, /ws"]
  web["Web app<br/>React 19 + MapLibre"]

  feeds --> ingestor
  pushers --> ingestor
  meters --> telemetry
  ingestor -- "AIS_RAW" --> processor
  processor -- "AIS_POSITION" --> analytics
  fleet -- "FLEET" --> analytics
  geo -- "GEO" --> safety
  geo -- "GEO" --> surveillance
  telemetry -- "FUEL" --> emission
  safety -- "ALERTS, SAFETY" --> notification
  surveillance -- "ALERTS" --> notification
  emission -- "EMISSION" --> notification
  processor -- "AIS_POSITION" --> notification
  notification -- "Socket.IO /ws" --> gw
  gw <-- "HTTPS, WebSocket" --> web
```

Katalog yang dihasilkan dari kode / catalogs generated from the code: [`docs/EVENTS.md`](docs/EVENTS.md)
(setiap event, subject, stream, produsen dan konsumen) dan [`docs/API.md`](docs/API.md) (setiap
endpoint melalui gateway dengan izinnya).

## Repositori / Repositories

**Bahasa Indonesia.** Multi-repo dengan satu repositori pusat (pemilik GitHub `DarmawanWeb`). Setiap
layanan, paket bersama dan aplikasi web adalah repositori sendiri yang dipasang sebagai _submodule_
dengan URL relatif; di sini semuanya terpasang sebagai satu _pnpm workspace_. Setiap layanan punya
README lengkap (konfigurasi, endpoint, event, izin, operasi).

**English.** Multi-repo with one central repository (GitHub owner `DarmawanWeb`). Every service, the
shared packages and the web app are repositories of their own, mounted as submodules with relative
URLs and installed here as one pnpm workspace. Every service README is a full handbook
(configuration, endpoints, events, permissions, operations).

| Path                                                       | Repository                                                                                    | Kind                                                        | Package / image                                               |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------- |
| `/`                                                        | [`ais-its-platform`](https://github.com/DarmawanWeb/ais-its-platform)                         | central: infra, docs, workspace, e2e, tools, templates      | —                                                             |
| [`packages/ais-its-contracts`](packages/ais-its-contracts) | [`ais-its-contracts`](https://github.com/DarmawanWeb/ais-its-contracts)                       | libraries: contracts + NestJS kit with the Detector SDK     | `@darmawanweb/ais-its-contracts`, `@darmawanweb/ais-its-nest` |
| [`services/auth`](services/auth/README.md)                 | [`ais-its-auth-service`](https://github.com/DarmawanWeb/ais-its-auth-service)                 | identity, tenancy, JWKS, API keys, audit                    | `ghcr.io/darmawanweb/ais-its-auth-service`                    |
| [`services/ais-pipeline`](services/ais-pipeline/README.md) | [`ais-its-pipeline`](https://github.com/DarmawanWeb/ais-its-pipeline)                         | AIS ingestor + processor (AIS data only)                    | `ghcr.io/darmawanweb/ais-its-pipeline`                        |
| [`services/fleet`](services/fleet/README.md)               | [`ais-its-fleet-service`](https://github.com/DarmawanWeb/ais-its-fleet-service)               | vessel master and reference data                            | `ghcr.io/darmawanweb/ais-its-fleet-service`                   |
| [`services/telemetry`](services/telemetry/README.md)       | [`ais-its-telemetry-service`](https://github.com/DarmawanWeb/ais-its-telemetry-service)       | fuel readings (REST, MQTT), devices                         | `ghcr.io/darmawanweb/ais-its-telemetry-service`               |
| [`services/emission`](services/emission/README.md)         | [`ais-its-emission-service`](https://github.com/DarmawanWeb/ais-its-emission-service)         | fuel, CO2, CII, SEEMP                                       | `ghcr.io/darmawanweb/ais-its-emission-service`                |
| [`services/geo`](services/geo/README.md)                   | [`ais-its-geo-service`](https://github.com/DarmawanWeb/ais-its-geo-service)                   | zones and geofences                                         | `ghcr.io/darmawanweb/ais-its-geo-service`                     |
| [`services/safety`](services/safety/README.md)             | [`ais-its-safety-service`](https://github.com/DarmawanWeb/ais-its-safety-service)             | navigational safety detectors                               | `ghcr.io/darmawanweb/ais-its-safety-service`                  |
| [`services/surveillance`](services/surveillance/README.md) | [`ais-its-surveillance-service`](https://github.com/DarmawanWeb/ais-its-surveillance-service) | illegal-activity detectors                                  | `ghcr.io/darmawanweb/ais-its-surveillance-service`            |
| [`services/notification`](services/notification/README.md) | [`ais-its-notification-service`](https://github.com/DarmawanWeb/ais-its-notification-service) | alerts, delivery, e-mail, realtime                          | `ghcr.io/darmawanweb/ais-its-notification-service`            |
| [`apps/web`](apps/web/README.md)                           | [`ais-its-web`](https://github.com/DarmawanWeb/ais-its-web)                                   | web app                                                     | `ghcr.io/darmawanweb/ais-its-web`                             |
| [`legacy/be`](legacy/be)                                   | [`ais-its-mvp-api`](https://github.com/DarmawanWeb/ais-its-mvp-api)                           | MVP API `/api/v1` until the cut-over (not in the workspace) | `ghcr.io/darmawanweb/ais-its-mvp-api`                         |

Di repositori pusat juga / also in this repository: [`infra/`](infra/README.md) (compose, PostgreSQL
bootstrap, NATS, Traefik, observability, Helm), [`e2e/`](e2e) (uji end-to-end / end-to-end tests),
[`templates/nest-service`](templates/nest-service/TEMPLATE.md) + [`scripts/new-service.mjs`](scripts/new-service.mjs),
[`tools/mongo-migrator`](tools/mongo-migrator/README.md).

### Riwayat MVP → v2 / MVP → v2 history

**Bahasa Indonesia.** Tiga repositori MVP **di-rename** (GitHub menyimpan riwayat dan mengalihkan URL
lama) dan keadaan terakhir MVP diberi tag **`mvp-final`**, sehingga evolusi MVP → v2 tetap terlihat.

**English.** The three MVP repositories were **renamed** (GitHub keeps their history and redirects the
old URLs) and their last MVP state is tagged **`mvp-final`**, so the evolution MVP → v2 stays visible.

| MVP repository         | v2 repository      | Where the MVP lives                                                                                 |
| ---------------------- | ------------------ | --------------------------------------------------------------------------------------------------- |
| `ais-its-cii-seemp`    | `ais-its-platform` | tag `mvp-final` of this repository                                                                  |
| `ais-its-cii-seemp-fe` | `ais-its-web`      | tag `mvp-final` (branch `mvp-version`); v2 on `main`, the branch `.gitmodules` tracks               |
| `ais-its-cii-seemp-be` | `ais-its-mvp-api`  | tag `mvp-final`; hardened on branch `fix/phase-0-hardening`, served at `/api/v1` until the cut-over |

Perubahan yang disengaja terhadap MVP / intentional changes from the MVP:
[PLATFORM_SPEC.md §15](docs/PLATFORM_SPEC.md#15-intentional-changes-from-legacy).

## Mulai cepat / Quick start

**Bahasa Indonesia.** Kebutuhan: Node.js ≥ 22.12 (disarankan 24), pnpm 10.28 (`corepack enable`),
Docker dengan Compose ≥ 2.30. Paket `@darmawanweb/*` di-link dari `packages/ais-its-contracts`, jadi
tidak perlu token registry.

**English.** Requirements: Node.js ≥ 22.12 (24 recommended), pnpm 10.28 (`corepack enable`), Docker
with Compose ≥ 2.30. The `@darmawanweb/*` packages are linked from `packages/ais-its-contracts`, so no
registry token is needed.

```bash
git clone --recurse-submodules git@github.com:DarmawanWeb/ais-its-platform.git
cd ais-its-platform
pnpm bootstrap          # submodules, install, build the shared packages, copy .env.example → .env
pnpm infra:up           # postgres, nats, valkey, s3, mailpit, gateway, observability (martin: --profile tiles)
pnpm dev                # every service + the web app in watch mode (turbo) → http://localhost:8000
pnpm build | typecheck | lint | test   # whole workspace (turbo); pnpm test:int = testcontainers suites
pnpm new:service        # scaffold a new service from templates/nest-service
```

Masuk sebagai admin platform / sign in as the platform admin **`admin@ais-its.local`** /
**`ChangeMe123!`** (hanya pengembangan / development only). Mode dev menjalankan layanan di host di
belakang gateway / dev mode runs the services on the host behind the gateway.

| URL                              | Apa / What                                                                                                      |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| http://localhost:8000            | gateway: web app, `/api/v2/*`, `/ws`                                                                            |
| http://localhost:3000            | Grafana (dashboard _AIS Maritime Intelligence overview_)                                                        |
| http://localhost:8025            | Mailpit (e-mail undangan, reset, alert / invite, reset, alert mail)                                             |
| http://localhost:8090/dashboard/ | Traefik dashboard                                                                                               |
| http://localhost:8222            | NATS monitoring                                                                                                 |
| http://localhost:300x/docs       | Swagger UI per layanan / per service (ports: [spec §3](docs/PLATFORM_SPEC.md#3-local-topology-ports-and-hosts)) |

Semua URL, kredensial dev dan pemecahan masalah / every URL, development credential and
troubleshooting: [`infra/README.md`](infra/README.md).

## Mode stack / Stack mode

**Bahasa Indonesia.** Mode stack menjalankan semua proses dan aplikasi web di container (image dibangun
dari workspace oleh [`infra/docker/Dockerfile`](infra/docker/Dockerfile), proyek compose `aisits`,
upstream gateway `stack`), menunggu sehat, lalu mengisi data awal. Jangan menjalankan dua stack
sekaligus.

**English.** Stack mode runs every process and the web app in containers (images built from the
workspace by [`infra/docker/Dockerfile`](infra/docker/Dockerfile), compose project `aisits`, gateway
upstreams `stack`), waits until healthy and seeds first-run data.

```bash
pnpm stack:up             # build, start, wait healthy, seed → http://localhost:8000
pnpm stack:up -- --e2e    # with the e2e overlay (shorter detector windows, simulated primary feed, webhook receiver)
pnpm e2e                  # end-to-end suite through the gateway: API scenarios, then Playwright (pnpm e2e:api / e2e:ui)
pnpm stack:ps             # status · pnpm stack:logs -- auth notification
pnpm stack:down           # stop (data kept; -- --volumes wipes it)
```

Uji end-to-end menyediakan organisasi dan penggunanya sendiri per eksekusi; tangkapan layar dokumentasi
ada di / the end-to-end suite provisions its own organizations and users per run; documentation
screenshots are in [`e2e/ui/screenshots`](e2e/ui/screenshots). Produksi / production: Helm chart
[`infra/helm`](infra/helm/README.md).

## Dokumentasi / Documentation

| Dokumen / Document                                                                                                                                                             | Isi / Contents                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| [`docs/PLATFORM_SPEC.md`](docs/PLATFORM_SPEC.md)                                                                                                                               | spesifikasi normatif / normative engineering specification (repositories, ports, env, HTTP, events, identity, realtime, services)  |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)                                                                                                                                 | context and container views, data flow, data ownership, events, HA, tenancy, realtime, observability, deployment, extension points |
| [`docs/adr/`](docs/adr/README.md)                                                                                                                                              | Architecture Decision Records (MADR)                                                                                               |
| [`docs/EVENTS.md`](docs/EVENTS.md)                                                                                                                                             | katalog event yang dihasilkan / generated event catalog                                                                            |
| [`docs/API.md`](docs/API.md)                                                                                                                                                   | katalog API yang dihasilkan / generated API catalog                                                                                |
| [`docs/RUNBOOK.md`](docs/RUNBOOK.md)                                                                                                                                           | operasi / operations: deployment, migrations, backups, scaling, key rotation, incidents                                            |
| [`docs/METHODOLOGY.md`](docs/METHODOLOGY.md)                                                                                                                                   | metodologi & referensi / methodology and references                                                                                |
| [`docs/migration/MONGO_TO_V2.md`](docs/migration/MONGO_TO_V2.md)                                                                                                               | runbook migrasi MongoDB → v2 / MongoDB migration runbook                                                                           |
| [`infra/README.md`](infra/README.md), [`infra/helm/README.md`](infra/helm/README.md)                                                                                           | infrastruktur lokal dan produksi / local and production infrastructure                                                             |
| [`CHANGELOG.md`](CHANGELOG.md)                                                                                                                                                 | rilis platform / platform releases                                                                                                 |
| `services/*/README.md`, [`apps/web/README.md`](apps/web/README.md), [`packages/ais-its-contracts/packages/nest/README.md`](packages/ais-its-contracts/packages/nest/README.md) | handbook per repositori / per-repository handbooks                                                                                 |

Katalog event dan API dibuat ulang dengan / the event and API catalogs are regenerated with
`pnpm docs:catalogs`; CI memeriksa / CI checks `pnpm docs:catalogs:check`.

## Metodologi & referensi / Methodology & references

**Bahasa Indonesia.** Setiap rumus, konstanta empiris, ambang dan aturan harus tertelusur ke sumbernya
([spec §17](docs/PLATFORM_SPEC.md#17-methodology-and-references-traceability-of-every-formula)).
Sumber kebenaran tunggal: [`docs/METHODOLOGY.md`](docs/METHODOLOGY.md) (Bahasa Indonesia dengan abstrak
bahasa Inggris) dan katalog mesin [`docs/references/methods.json`](docs/references/methods.json) +
[`docs/references/references.json`](docs/references/references.json) — lebih dari 120 metode dan 160
referensi (regulasi IMO MEPC, literatur hambatan kapal, CPA/TCPA, dll.). Katalog ini dikirim dalam
`@darmawanweb/ais-its-contracts` (subpath `./references`) sehingga layanan dan aplikasi web menampilkan
data yang sama. Kode yang mengimplementasikan metode membawa tag TSDoc `@method <id>`; CI
`references:verify` memastikan setiap metode berstatus `implemented` benar-benar ada di modul yang
disebut. Nilai yang hanya berasal dari tesis ditandai "perlu sitasi" (`needsCitation`).

**English.** Every formula, empirical constant, threshold and rule is traceable to its source. The
single source of truth is [`docs/METHODOLOGY.md`](docs/METHODOLOGY.md) plus the machine-readable
catalog in [`docs/references/`](docs/references/README.md), shipped in the contracts package
(`./references`). Domain functions carry `@method <id>` TSDoc tags, `references:verify` checks every
implemented method against its module, CII/SEEMP responses carry `methodIds` and alerts a `methodId`,
and the web app links each computed figure to its sources. Values from the thesis without a verified
external source are flagged "needs citation".

## Migrasi data MVP / MVP data migration

**Bahasa Indonesia.** Data MVP (MongoDB) dipindahkan ke v2 dengan
[`tools/mongo-migrator`](tools/mongo-migrator/README.md): data master lewat API layanan pemilik (sehingga
snapshot FLEET, outbox dan audit mengalir seperti produksi), riwayat (posisi AIS, bacaan bahan bakar,
hasil transhipment) dengan SQL langsung oleh role `mongo_migrator` tanpa menjadi event live atau alert.
Urutan: pra-pemeriksaan → backup → `plan` → MVP read-only → `run` (idempoten, dapat dilanjutkan) →
`verify` → pemeriksaan pasca-migrasi. Runbook: [`docs/migration/MONGO_TO_V2.md`](docs/migration/MONGO_TO_V2.md);
keputusan: [ADR-0011](docs/adr/0011-mongodb-migration-strategy.md).

**English.** The MVP data (MongoDB) moves into v2 with the migrator: master data through the owning
services' APIs, history by direct SQL as the least-privilege role `mongo_migrator`, never as live
events or alerts; `plan` → MVP read-only → `run` → `verify`. See the runbook above.

## Kontribusi / Contributing

**Bahasa Indonesia.**

- Spesifikasi bersifat normatif: bila kode dan [`docs/PLATFORM_SPEC.md`](docs/PLATFORM_SPEC.md) berbeda,
  perbaiki salah satunya dalam perubahan yang sama.
- Setiap repositori: `pnpm build`, `pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm format`;
  _conventional commits_ (commitlint + Husky); CHANGELOG _keep-a-changelog_; `openapi.json` dibuat ulang
  dengan `pnpm openapi` dan di-commit; lalu `pnpm docs:catalogs` di sini.
- **Layanan baru:** `pnpm new:service --name <nama> --schema <skema> --port <port> --title "…"
--description "…" [--kind detector --domain safety|surveillance]` menghasilkan layanan lengkap dari
  [`templates/nest-service`](templates/nest-service/TEMPLATE.md) (README, CI, Dockerfile, migrasi, tes).
  Daftarkan di platform: tabel §1 dan submodule, port §3, skema dan role di
  [`infra/postgres/bootstrap.sql`](infra/postgres/bootstrap.sql), rute gateway §12, id metode §17.
- **Detektor baru:** satu kelas `@RegisterDetector()` dengan Detector SDK
  (`@darmawanweb/ais-its-nest/analytics`: `VesselStateStore`, `TrackBuffer`, `PairSearch`,
  `ZoneIndex`, `AlertEmitter`, `DetectorTestHarness`) di layanan safety/surveillance atau layanan
  detektor baru; tipe alert baru ditambahkan ke registri `ALERT_TYPES` di contracts (rilis minor) dan
  metodenya ke katalog. Lihat [ARCHITECTURE.md — titik ekstensi](docs/ARCHITECTURE.md#extension-points).

**English.** The spec is normative (fix code or spec in the same change). Every repository builds,
tests, lints, typechecks and formats with pnpm, uses conventional commits and a keep-a-changelog
CHANGELOG, and commits its regenerated `openapi.json`. A new service is `pnpm new:service` (plain or
`--kind detector`) followed by its registration in the platform (spec §1, §3, §6, §12, §17); a new
analytic is one detector class on the Detector SDK plus its alert type in the contracts registry and
its methods in the catalog — see [extension points](docs/ARCHITECTURE.md#extension-points).

## Lisensi / License

**Private License** — hak cipta / copyright © DarmawanWeb. Penggunaan dan modifikasi terbatas pada
pengguna yang diberi izin / use and modification are restricted to authorized users only
(`"license": "UNLICENSED"`).
