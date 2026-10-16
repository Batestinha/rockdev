# Dataset refresh

The admin dataset panel reports the last source check, source publication date
when supplied, last import, next check, candidate state, and failure or deferral.
“Check now” queues an audited, idempotent check. Existing data stays available
until the replacement passes validation and publication.

| Source | Check interval | Replacement |
| --- | --- | --- |
| Portugal OSM | 7 days | One PBF supplies map detail, trails, geographic search and exclusions, authoring approaches, native and offline navigation. |
| Protomaps | 7 days | Compatible schema 4 regional extract. Its source date is independent of the OSM detail date. |
| ICNF, Mirandela and Cantanhede routes | 7 days | Rebuild only when the complete normalized source changes. |
| COS and IFAP Baldios | 30 days | Discover the latest supported official edition, hash the entire download, rebuild changed content. Legacy storage keys remain stable. |
| Cadastre | 30 days | Complete source import. |
| Orthophotos, LiDAR and terrain acquisitions | 30 days | Check the daily DGT catalog and re-inventory previously acquired scope; acquire changed assets and newly available coverage in that scope. |
| LNEG geology | 90 days | Complete source comparison; rebuild changed content. |

Existing ICNF source schedules remain 30 days, with ZIF disabled. The DGT catalog
worker remains daily. Manual sources still require their supplied files.

DGT refresh preserves previous acquisitions and frozen scan inputs. Compatible
new LAZ acquisitions become immutable scanner sources. This does not restore the
retired LiDAR raster map pipeline. Live orthophoto WMS imagery continues to use
the configured provider mosaic; moving to an unsupported provider edition or
rebuilding the retained low-resolution imagery/MDT overview requires a qualified
map release. A catalog check is not an assertion that those retained map products
were rebuilt.

## Operation

Migration `317_dataset_refresh.sql` installs durable schedules, checks, versions,
jobs, requests, DGT scope associations and publication receipts. Provider failures
retry after 24 hours. Resource deferrals retry after 15 minutes. Workers use
expiring claims and retain completed stages across retries. An OSM download that
no longer matches the checked checksum queues a new source check.

Platform's `install-rockdev-dataset-refresh.mjs --profile FILE` installs the
two-minute dispatcher and transfers land-worker dispatch from its old timer.
All data operators run in the signed Rockdev image. Host work uses the heavy-work
lock, storage guard, resource reserve, explicit classifier subnet, and a separate
BuildKit builder. It does not interrupt another admitted job.

Publication retains a predecessor and a durable recovery journal. It stages
inactive database data, qualifies native routes on the mainland and islands,
and publishes the catalog and signed service images together. Failure restores
the retained database pointers, catalog and release. Startup recovers an
interrupted cutover before admitting more work. Previous map artifacts remain
available for existing offline packs and rollback.

Configuration is private and root-owned under `rockdev/dataset-refresh.json` in
the host configuration directory. The configured work and receipt roots own
candidate checkpoints and publication evidence. Do not remove a candidate with
an active claim, a pending journal, or artifacts referenced by a retained release.
