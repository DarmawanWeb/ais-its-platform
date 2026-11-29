# Build progress — AIS Maritime Intelligence v2

Catatan progres pembangunan v2 (dihapus/diringkas jadi CHANGELOG setelah selesai). Diperbarui setiap
tahap selesai supaya pekerjaan bisa dilanjutkan kapan saja, termasuk dari sesi baru setelah limit reset.

## Keputusan yang sudah diambil
- Multi-repo + 1 repo pusat (`ais-its-platform`); prefix repo `ais-its-*`; nama produk **AIS Maritime Intelligence**.
- MVP repos di-rename dengan riwayat utuh dan tag `mvp-final`: `ais-its-platform`, `ais-its-web`, `ais-its-mvp-api`.
- Stack: Node 24, pnpm 10, TypeScript 6 (ESM), NestJS 12 + Fastify 5, PostgreSQL 17 + TimescaleDB 2.32 + PostGIS 3.7,
  NATS JetStream (+MQTT), Valkey, S3-compatible storage, Traefik, OpenTelemetry/Grafana; web React 19 + Vite 8 +
  TanStack Query + MapLibre/deck.gl.
- Domain dipisah: pipeline AIS hanya data; **safety** (EWS pipa, risiko tubrukan CPA/TCPA, detektor keselamatan lain),
  **surveillance** (transhipment, illegal fishing, dark vessel, anomali, pelanggaran zona), **geo** (zona/geofence),
  emission (CII/SEEMP), telemetry, fleet, auth, notification. Semua detektor memakai Detector SDK bersama.
- Setiap rumus/aturan harus punya sumber (lihat `docs/METHODOLOGY.md`, `docs/references/*`, spesifikasi §17).

## Tahap
| # | Tahap | Status |
|---|---|---|
| 1 | Spesifikasi + kerangka repo pusat | ✅ selesai |
| 2 | Fondasi v2: `@darmawanweb/ais-its-contracts` 0.3.0 (+katalog referensi) dan `@darmawanweb/ais-its-nest` 0.2.0 (kit + Detector SDK), template + generator; 2 review, 36/37 temuan diperbaiki | ✅ selesai |
| 2b | Infrastruktur repo pusat: compose, Postgres bootstrap 9 role, NATS+MQTT, Traefik (18 router), Grafana, Helm `ais-its-*`, smoke 150/150 | ✅ selesai |
| 2c | Quick fix MVP: BE `fix/phase-0-hardening` (242 test) dan FE `fix/phase-0` | ✅ selesai, ter-push |
| 2d | Metodologi & referensi: `docs/METHODOLOGY.md`, 91 metode, 140 referensi (88 verified, 41 corrected, 11 unverified), 67 metode perlu sitasi tesis | ✅ selesai |
| 3 | Rename `ais-its` + pemisahan safety/geo/surveillance + Detector SDK | ✅ selesai (digabung ke tahap 2) |
| 4 | 9 service backend: auth, pipeline, fleet, telemetry, emission, geo, safety, surveillance, notification (build → review → fix) + migrator Mongo | ✅ 9/9 service selesai (build, review 75 temuan, perbaikan + test regresi), ter-push ke `main` masing-masing; migrator ✅ (tahap 5d) |
| 5 | Web v2 (foundation → fitur → integrasi) | ✅ selesai 2026-11-29 (`1624f19`, review 3 lensa + perbaikan, 512 unit/105 e2e). Sebelumnya: foundation ✅, review ✅ (16 temuan) dan perbaikan ✅ ter-push (`feat/platform-v2`, klien API 10 service); fitur: persiapan ✅ (mock route per fitur + mock socket.io), 5 kelompok berjalan (ops & surv dulu) → integrasi → review 3 lensa → perbaikan |
| 5b | Hardening platform: 45 laporan masalah kit/contracts dari 9 service → triage → perbaikan (nats, contracts, analytics, core) → rilis `ais-its-contracts` 0.4.0 + `ais-its-nest` 0.3.0 + template | ✅ 43 item diterima dan dikerjakan; contracts 0.4.0 + nest 0.3.0 dirilis (435 + 247 unit, 132 integration test), `UPGRADING.md`, template + spec 1.1.2 + gateway diperbarui; ter-push (kit `d426ff2`, pusat `ddbc50c`) |
| 5c | Upgrade 9 service ke kit baru: hapus workaround lokal, event resolusi alert, celah API dari web | ✅ safety ✅ 0.2.0 (`dda0d2c`), geo ✅ 0.2.0 (`f7102d0`), surveillance ✅ 0.2.0 (`c35e7b8`), ais-pipeline ✅ 0.2.0 (`508b1c0`), telemetry ✅ 0.2.0 (`2cf2d33`), emission ✅ 0.2.0, notification ✅ 0.2.0 (`ed51b1a`), fleet ✅ 0.2.0 (`afda5e5`); auth ✅ 0.2.0 (`065e9f5`). Celah API susulan putaran 1 ✅: safety `GET /safety/stats` (`026b681`), telemetry koneksi perangkat + nama kapal + status koneksi (`81603c1`) |
| 5d | Migrator MongoDB → v2 (`tools/mongo-migrator`, plan/run/verify/report, idempoten) | ✅ selesai: ledger fingerprint (edit di v2 tidak ditimpa), lock, retry penolakan sisi target; 14 temuan review diperbaiki; 191 unit test + 16 integration test; runbook `docs/migration/MONGO_TO_V2.md` |
| 6 | Integrasi, E2E seluruh stack, dokumentasi, push semua repo | ✅ verifikasi akhir selesai 2026-11-29 21:00 UTC (`wf_1dbab338-745`, `integration-workflow.js`); semua repo di-commit dan di-push 2026-11-29 21:20 UTC: kit `fcda797`, web `456f68d`, legacy/be `578f499`, service 0.2.1 auth `4dd7a8f`, ais-pipeline `b8ddc39`, fleet `e01edb4`, telemetry `e0017d7`, emission `3337a64`, geo `4872fd9`, safety `8c007e4`, surveillance `3798c7d`, notification `656c43e`; gitlink submodule repo pusat ikut diperbarui. Rilis 2026-11-29 ~22:00 UTC: `main` repo pusat dan `ais-its-web` = v2 (fast-forward dari `feat/platform-v2`); kit contracts 0.2.0–0.4.2 dan nest 0.1.0–0.3.2 di-publish ke GitHub Packages (tarball identik dengan registry lokal, integritas sama); lockfile 9 service + web mencatat URL `/download/` GitHub Packages; tag `v0.2.1` (9 service, di commit lockfile GitHub Packages) dan `v2.0.0` (repo pusat `08b41a5`) dibuat bertanda tangan tetapi push tag ditolak proxy sesi ini (403), jadi tag harus di-push dari luar sesi (lihat laporan akhir). Sync web ✅ 13:49; Workspace ✅ 15:14 (submodule, pnpm workspace, turbo, mode stack); E2E API ✅ 16:06 (101 tes); E2E UI ✅ 17:42 (Playwright di stack asli); Review ✅ 18:00 (14 temuan); Docs ✅ 18:24 (README, ARCHITECTURE, ADR, RUNBOOK, CHANGELOG, katalog API/EVENTS); Fix core-services ✅, Fix detection ✅ (9 service 0.2.1, kit 0.3.1); Fix platform ✅ (contracts 0.4.2 + nest 0.3.2: autentikasi NATS, field resolusi `RealtimeAlert`; Helm, hardening compose, LICENSE). Verifikasi akhir ✅: 9 service pindah ke contracts ^0.4.2 / nest ^0.3.2 (lockfile standalone, `NATS_*`, digest image, LICENSE; notification mengisi field resolusi realtime, emission mewajibkan `report:read` untuk laporan DCS); build/typecheck/lint/test/openapi:check/format:check seluruh root hijau; stack baru (volume dihapus, image dibangun ulang): E2E lengkap (101 API + 26 Playwright) hijau dua kali berturut-turut setelah perbaikan flake skenario 7; clone baru + `pnpm bootstrap` + `pnpm build` tanpa token registry |

## Status akhir (2026-11-29)

**Yang berjalan.** Platform v2 lengkap: 9 service backend (auth, ais-pipeline = ingestor + processor, fleet, telemetry,
emission, geo, safety, surveillance, notification; semua 0.2.1 di atas `@darmawanweb/ais-its-contracts` 0.4.2 dan
`@darmawanweb/ais-its-nest` 0.3.2), web app v2 (`apps/web`, branch `main`), gateway Traefik, infrastruktur
compose (PostgreSQL/TimescaleDB/PostGIS, NATS JetStream + MQTT, Valkey, S3, Mailpit, Grafana/OTel), chart Helm
`ais-its-platform`, migrator MongoDB → v2 (`tools/mongo-migrator`) dan API MVP (`legacy/be`, profil `legacy`).
Verifikasi akhir: build, typecheck, lint, unit test, `openapi:check` dan `format:check` seluruh workspace hijau; setiap
service lulus pemeriksaan repositorinya sendiri dengan lockfile standalone; E2E lengkap di stack baru (101 skenario API +
26 tes Playwright gateway/UI) hijau dua kali; clone baru dari checkout lokal bisa `pnpm bootstrap` dan `pnpm build`
tanpa token registry.

**Cara menjalankan.**
1. `pnpm bootstrap` (submodule, `pnpm install` di root, build paket bersama, salin `.env`).
2. Mode dev: `pnpm infra:up` lalu `pnpm dev`; buka http://localhost:8000 (`admin@ais-its.local` / `ChangeMe123!`, dev).
3. Mode stack: `pnpm stack:up` (di balik proxy: `AISITS_BUILD_CA=… AISITS_BUILD_NETWORK=host`), `pnpm stack:up -- --e2e`
   untuk suite E2E lalu `pnpm e2e`; `pnpm stack:down` (`-- --volumes` menghapus data).
4. Pemeriksaan: `pnpm build | typecheck | lint | test | openapi:check | docs:catalogs:check`.

**Masalah yang diketahui.**
- Kit 0.3.2 hanya memberi peringatan bila NATS produksi tanpa kredensial (minor berikutnya menolak); chart Helm sudah
  menolak render produksi tanpa `global.natsAuth`.
- typescript-eslint 8.74 belum diadopsi telemetry, safety dan surveillance (override `typescript-eslint: 8.73.0` di
  `pnpm-workspace.yaml` root tetap ada sampai itu dikerjakan).
- `legacy/be` (API MVP): dependensi produksi punya 69 advisori high dan 4 critical; daftar perbaikannya ada di laporan
  tahap 6 (di luar lingkup v2).
- Token akses yang sesinya sudah berakhir ditolak oleh auth dan gateway (forwardAuth); service lain memverifikasi token
  secara stateless, jadi di sana token berlaku sampai `ACCESS_TOKEN_TTL` (15 menit).
- Detektor tabrakan (safety) menua pasangan pada jam event global: laporan yang tertinggal lebih dari
  `COLLISION_MAX_AGE_S` (120 s) dari laporan terbaru (mis. feed satelit yang terlambat) bisa memecah satu pertemuan
  menjadi beberapa encounter.
- `helm-check.sh` dry-run sisi server (k3s) tidak dijalankan di VM ini (unduhan CRD dari GitHub diblokir); `helm lint`
  dan `helm template` dengan semua file values sudah.
- Tag `v2.0.0` (tautan compare di CHANGELOG) dan tag rilis repo lain dibuat koordinator saat rilis.
- Verifikasi berjalan di Node 22 (spesifikasi menargetkan Node 24; image Docker memakai Node 24).

*English summary: the whole v2 platform builds, passes every workspace and per-repository check, passes the complete
end-to-end suite twice on a fresh stack and bootstraps from a fresh clone without a registry token. Start with `pnpm
bootstrap`, then `pnpm infra:up` + `pnpm dev` or `pnpm stack:up`; known issues are listed above.*

## Workflow aktif (sesi ini)
Resume bila terpotong limit: `Workflow({scriptPath: "<scratchpad>/<script>", resumeFromRunId: "<run id>"})`.

| Workflow | Run ID | Script di scratchpad |
|---|---|---|
| Fitur web (prep → 5 kelompok → integrasi → review → perbaikan) | `wf_e119b954-096` | `fe-features-workflow.js` |
| Hardening kit (triage → nats/contracts/analytics/core → rilis) — ✅ selesai 2026-11-22 16:10 UTC | `wf_f1f66318-c72` | `kit-hardening-workflow.js` |
| Upgrade service U1a: safety (upgrade → review → perbaikan) — ✅ selesai 21:50 UTC | `wf_f4672787-a28` | `services-upgrade-workflow.js` + args `{"services":["safety"]}` |
| Upgrade service U1b: surveillance, geo — ✅ selesai 01:50 UTC | `wf_80e5fe76-b42` | `services-upgrade-workflow.js` + args `{"services":["surveillance","geo"]}` |

| Upgrade service U2a: ais-pipeline, telemetry, emission — ✅ selesai 03:10 UTC | `wf_eb10a1b6-993` | `services-upgrade-workflow.js` + args `{"services":["ais-pipeline","telemetry","emission"]}` |
| Celah API susulan putaran 1: safety (`GET /safety/stats`), telemetry (detail koneksi perangkat, nama kapal + status perangkat) — ✅ selesai 2026-11-26 21:27 UTC | `wf_eb9aca3c-305` | `late-gaps-workflow.js` + args dari `late-gaps-round1.json` |
| Upgrade service U2b: notification, fleet, auth — ✅ selesai 2026-11-26 21:50 UTC | `wf_febac7a1-56d` | `services-upgrade-workflow.js` + args `{"services":["notification","fleet","auth"]}` |

Rencana sisa 5c: Celah API susulan untuk service yang sudah di-upgrade lebih dulu (mis. safety
`GET /safety/stats` dari kelompok fleet) dikerjakan dalam satu putaran "late gaps" setelah integrasi web.
Tindak lanjut tahap 6 dari upgrade: Helm `values.yaml` safety masih `replicaCount: 1` + `Recreate`; ubah ke ≥ 2 replika
`RollingUpdate` (maxUnavailable 0) untuk detektor yang sudah di-upgrade, sesuaikan `infra/helm/README.md`.
Tindak lanjut kit (patch 0.3.1 berjalan lebih awal di workflow `wf_623e7075-038`, daftar di `seemp-ref/notes/kit-followups.md`): consumer eksklusif yang
terputus dari NATS tetap aktif setelah TTL pin; pesan yang ter-buffer melewati jeda > TTL diproses dengan pin lama;
drain NATS saat shutdown tanpa batas waktu; deskripsi OpenAPI `@RequirePlatformAdmin()` menyebut API key walau rute menolak API key.
| Migrator Mongo (build → review → perbaikan) — ✅ selesai 2026-11-22 11:55 UTC | `wf_8f7d6d22-70f` | `migrator-workflow.js` |
| Patch kit (nest 0.3.1 / contracts 0.4.1: consumer eksklusif, drain NATS, OpenAPI admin, label audit, metode security, catatan katalog) + Helm replika/rolling update — ✅ selesai 2026-11-29 10:50 UTC: contracts 0.4.1 + nest 0.3.1 dirilis (kit `2b0c580`), Helm `2551d23`, docs/template `98dd999` | `wf_623e7075-038` | `kit-patch-workflow.js` (salinan dari `~/.claude/projects/.../workflows/scripts/ais-its-kit-patch-wf_623e7075-038.js`) |

Berikutnya (script sudah siap di scratchpad):
- Tahap 5c: `node gen-upgrade-notes.mjs` (catatan per service di `seemp-ref/notes/upgrade/` dari triage kit, panduan
  rilis dan `apiGaps` web), lalu `services-upgrade-workflow.js` dengan `args.services`: U1 safety, surveillance, geo
  (setelah kelompok web ops & surv), U2 auth, fleet, ais-pipeline, telemetry, emission, notification (setelah kelompok
  fleet, emis, admin).
- Tahap 6: `integration-workflow.js`: sinkronisasi web → workspace/submodule/mode stack → E2E API + UI → review 2 lensa
  → perbaikan per kluster + dokumentasi → verifikasi akhir (clone baru).

## Cara melanjutkan (untuk sesi berikutnya)
1. Clone `ais-its-platform` branch `feat/platform-v2` beserta repo `ais-its-*` lain yang sudah ter-push. Bila ada
   branch `wip/*` yang lebih baru dari branch utama repo itu, isinya adalah pekerjaan yang belum selesai di-review:
   checkout branch utama lalu ambil isi WIP-nya (`git checkout wip/<nama> -- .`) sebelum melanjutkan workflow.
2. Siapkan registry npm lokal (Verdaccio) untuk scope `@darmawanweb` bila package belum ada di GitHub Packages,
   dan image Docker yang dipakai test (`timescale/timescaledb-ha:pg17`, `nats`, `valkey/valkey:8-alpine`, `axllent/mailpit`, `rustfs/rustfs`).
3. Lanjutkan tahap pertama yang belum ✅ pada tabel di atas; semua instruksi teknis ada di `docs/PLATFORM_SPEC.md`.

## Catatan limit pemakaian
- Jendela limit 5 jam. Check-in otomatis tiap 2 jam (scheduled task "Auto-lanjut build AIS Maritime Intelligence")
  me-resume workflow yang terpotong; hasil agent yang sudah selesai tidak diulang.
- 2026-11-20 16:00 UTC: limit pertama — fondasi (platform/template/review), perbaikan infra, polish MVP, verifikasi
  metodologi tertunda; di-resume 2026-11-21 08:30 UTC.
- 2026-11-21 13:20 UTC: limit kedua (hardening fondasi tertunda); di-resume 14:27 UTC.
- 2026-11-21 ~16:20 UTC: limit ketiga (build 9 service + perbaikan web tertunda); WIP ter-push 18:28 UTC; resume terjadwal 19:23 UTC.
- 2026-11-21 20:27 UTC: limit keempat (build telemetry/safety/notification, review dan perbaikan tertunda); hasil build
  6 service ter-push; di-resume 22:28 UTC.
- 2026-11-21 23:47 UTC: limit kelima (review telemetry dan perbaikan review 6 service tertunda); di-resume
  2026-11-22 04:30 UTC setelah reset 03:20 UTC.
- 2026-11-22 ~07:00 UTC: limit keenam (fitur web, hardening kit, migrator tertunda); di-resume 10:28 UTC setelah reset
  09:20 UTC.
- 2026-11-22 ~12:20 UTC: limit ketujuh (rilis kit dan 5 kelompok fitur web tertunda; migrator sempat selesai);
  di-resume 15:28 UTC setelah reset 15:20 UTC. Check-in otomatis kini tiap jam (menit :26).
- 2026-11-22 ~17:15 UTC: limit kedelapan (review safety dan geo, upgrade surveillance, kelompok web fleet/emis/admin
  tertunda; upgrade safety dan geo sempat selesai); di-resume 20:28 UTC setelah reset 20:20 UTC.
- 2026-11-22 ~21:53 UTC: limit kesembilan (perbaikan surveillance, review ais-pipeline/telemetry, upgrade emission,
  kelompok web admin tertunda); di-resume 2026-11-23 01:30 UTC setelah reset 01:20 UTC (dockerd perlu `containerd.pid`
  basi dihapus: `rm -f /var/run/docker/containerd/containerd.pid`).
- 2026-11-23 ~03:28 UTC: limit kesepuluh (review notification/fleet, upgrade auth, integrasi web tertunda; telemetry dan
  emission sempat selesai); di-resume 06:28 UTC setelah reset 06:20 UTC.
- 2026-11-23 ~07:00 UTC: limit mingguan (perbaikan notification/fleet, upgrade auth, review celah telemetry, perbaikan
  `GET /safety/stats`, integrasi web tertunda); di-resume 2026-11-26 20:30 UTC setelah reset 20:00 UTC. Build cache
  Docker dipangkas (disk tinggal 3 GB). Cadangan pekerjaan yang belum di-commit ter-push ke branch terpisah tanpa
  mengubah branch utama: `wip/platform-v2-features` (web) dan `wip/v0.2.0` (auth, fleet, notification, safety,
  telemetry); script `scratchpad/wip-snapshot.sh <repo> <branch>`.
- 2026-11-26 ~22:30 UTC: limit kesebelas (integrasi web, implementasi patch kit dan review Helm tertunda; implementasi
  Helm sempat selesai); restart worker mematikan dockerd dan Verdaccio (dinyalakan lagi 00:27 UTC). Cadangan WIP:
  `wip/platform-v2-features` (web), `wip/kit-0.3.1` (kit), `wip/platform-v2-central` (Helm). Resume terjadwal
  check-in 01:26 UTC setelah reset 01:20 UTC.
