# Testnet restore evidence

Run on 4 November 2026 with the CLI from the code in tag `sprint1`, against the Soroban testnet. Source account: `GBHBJH4MG6GPNVPZLB5AOLTDWGDOI3H7GDATDIMMCAWH3VXTLTR26MHQ`. Data keys came from the StellarExpert API (`--from-explorer`). Every hash below was read again from Horizon testnet after the run. Each transaction is `successful: true` and holds exactly one `restore_footprint` operation (RestoreFootprintOp).

Plan files and run logs are in `evidence/plans/`.

## Result against the scope text

| Scenario | Result |
|---|---|
| LV-02, more than one transaction | CA4OG restored with 17 transactions, CA373H with 13 |
| LV-02, each hash recorded | Tables below |
| LV-02, second run sends nothing | CA4OG second run: 0 transactions sent, 0 fee. CA373H third run: 0 sent, 0 fee |
| Fee ceiling stop and resume | CA373H, shown below |

## Evidence contract CA4OG

Contract: `CA4OG7HZZZ2D5KMY6JIGBBKGV3TOWQUCFHIXKLGOV57I3RDHENGE6QI7`

Plan JSON: `evidence/plans/ca4og-plan.json` (plan output in `ca4og-plan.log`)

Plan: 3,302 data keys from StellarExpert, 3,304 entries checked, 3,303 archived, 1 live and skipped, 17 transactions, planned fee 12.9231637 XLM. The binding limit is entries (200 per transaction).

Command: `restore evidence/plans/ca4og-plan.json --max-total-fee 30`. Log: `evidence/plans/ca4og-run1.log`. Result: 17 transactions sent, fee charged 11.5577073 XLM.

| # | Ledger | Result | Operation | Fee charged (stroops) | Hash |
|---|---|---|---|---|---|
| 1 | 5550424 | SUCCESS | RestoreFootprintOp | 7067722 | [`101a3c82c082a4f71fa55141939df3f2d2c5f0125312961d27650fe32f85aa62`](https://stellar.expert/explorer/testnet/tx/101a3c82c082a4f71fa55141939df3f2d2c5f0125312961d27650fe32f85aa62) |
| 2 | 5550429 | SUCCESS | RestoreFootprintOp | 7067722 | [`598bd821a5b5bac17cc36fba721409ad57248adeefe6512f84bf2b3954950ba0`](https://stellar.expert/explorer/testnet/tx/598bd821a5b5bac17cc36fba721409ad57248adeefe6512f84bf2b3954950ba0) |
| 3 | 5550433 | SUCCESS | RestoreFootprintOp | 7067722 | [`8beaca87a140cfb61df69633df73780d45d6cbc08d537eb1287e9d561d2746db`](https://stellar.expert/explorer/testnet/tx/8beaca87a140cfb61df69633df73780d45d6cbc08d537eb1287e9d561d2746db) |
| 4 | 5550435 | SUCCESS | RestoreFootprintOp | 7067722 | [`1fc32e1147b6aea3deb27cbe8d265593f75a1991cf4dc59e60e55fc7b628aab5`](https://stellar.expert/explorer/testnet/tx/1fc32e1147b6aea3deb27cbe8d265593f75a1991cf4dc59e60e55fc7b628aab5) |
| 5 | 5550438 | SUCCESS | RestoreFootprintOp | 7067722 | [`30d3068c01c4a78df9b72a59dedd009102ad2396be957c585142ef686b01bad0`](https://stellar.expert/explorer/testnet/tx/30d3068c01c4a78df9b72a59dedd009102ad2396be957c585142ef686b01bad0) |
| 6 | 5550440 | SUCCESS | RestoreFootprintOp | 7067722 | [`80c45d1fa78044997b21a64622edda077d76c790180469b92903d1095962b28e`](https://stellar.expert/explorer/testnet/tx/80c45d1fa78044997b21a64622edda077d76c790180469b92903d1095962b28e) |
| 7 | 5550443 | SUCCESS | RestoreFootprintOp | 7067722 | [`5a1374303cb76a7296b369cde0a958758c2efcc881f793deaf61325694ec8236`](https://stellar.expert/explorer/testnet/tx/5a1374303cb76a7296b369cde0a958758c2efcc881f793deaf61325694ec8236) |
| 8 | 5550446 | SUCCESS | RestoreFootprintOp | 7067722 | [`86e4206a0b891c947e13415e2ca3df99fc893f39af14de9198f6ac603a0b6f32`](https://stellar.expert/explorer/testnet/tx/86e4206a0b891c947e13415e2ca3df99fc893f39af14de9198f6ac603a0b6f32) |
| 9 | 5550450 | SUCCESS | RestoreFootprintOp | 6965472 | [`b6175bdd5779680b50a028f914a6adc1d131ba14c4168f5f70ad5eeb6b21ea5b`](https://stellar.expert/explorer/testnet/tx/b6175bdd5779680b50a028f914a6adc1d131ba14c4168f5f70ad5eeb6b21ea5b) |
| 10 | 5550454 | SUCCESS | RestoreFootprintOp | 6930473 | [`a58b2fb1b55c318dbd90ce70a14df6bea8c11a60c6648f42e283f9cac4c583c3`](https://stellar.expert/explorer/testnet/tx/a58b2fb1b55c318dbd90ce70a14df6bea8c11a60c6648f42e283f9cac4c583c3) |
| 11 | 5550458 | SUCCESS | RestoreFootprintOp | 6930473 | [`de80e6b21028adbb1978b1c2015576e994b80aceeef452cec2640e9121ecd62e`](https://stellar.expert/explorer/testnet/tx/de80e6b21028adbb1978b1c2015576e994b80aceeef452cec2640e9121ecd62e) |
| 12 | 5550462 | SUCCESS | RestoreFootprintOp | 6930473 | [`1dca69859fa9d1dc0489970e556b820279084c0d425f350ac8434627643176f5`](https://stellar.expert/explorer/testnet/tx/1dca69859fa9d1dc0489970e556b820279084c0d425f350ac8434627643176f5) |
| 13 | 5550466 | SUCCESS | RestoreFootprintOp | 6930473 | [`3b069b3fdb3b500385126660989b4209ca89706b67555db1e41aaf72f591747e`](https://stellar.expert/explorer/testnet/tx/3b069b3fdb3b500385126660989b4209ca89706b67555db1e41aaf72f591747e) |
| 14 | 5550470 | SUCCESS | RestoreFootprintOp | 6930473 | [`9e4f85c38ba448a49e8235599881e1066daa6c6586e61703c53dc41bbb05360e`](https://stellar.expert/explorer/testnet/tx/9e4f85c38ba448a49e8235599881e1066daa6c6586e61703c53dc41bbb05360e) |
| 15 | 5550473 | SUCCESS | RestoreFootprintOp | 6930473 | [`b5fa865ed92a27aa0130875bdac19171dad07d029df67511fdc1e28ea0efe076`](https://stellar.expert/explorer/testnet/tx/b5fa865ed92a27aa0130875bdac19171dad07d029df67511fdc1e28ea0efe076) |
| 16 | 5550477 | SUCCESS | RestoreFootprintOp | 6930473 | [`d896f741714cbe703a62a674ce2d4da51894c65cef647f63fd5ffbd3da7484bc`](https://stellar.expert/explorer/testnet/tx/d896f741714cbe703a62a674ce2d4da51894c65cef647f63fd5ffbd3da7484bc) |
| 17 | 5550480 | SUCCESS | RestoreFootprintOp | 3556514 | [`48bb8b8e945a6d897a35c84aa81ae2da7f60da4221d08bcfd4554a808395200c`](https://stellar.expert/explorer/testnet/tx/48bb8b8e945a6d897a35c84aa81ae2da7f60da4221d08bcfd4554a808395200c) |

Second run with the same command: `Done: 0 transactions sent, fee charged 0.0000000 XLM.` All 17 transactions were reported as "every entry is already live, skipped". Log: `evidence/plans/ca4og-run2.log`.

## Rehearsal contract CA373H, fee ceiling stop and resume

Contract: `CA373HFZCBPUI7IR5BHYGVMCDJOO4PIP22VHERTDISUW6RYECNCJS43F`

Plan JSON: `evidence/plans/ca373h-plan.json`

Plan: 2,568 data keys, 2,570 entries checked, 2,569 archived, 1 live and skipped, 13 transactions, planned fee 7.9569520 XLM.

1. Stop. Command `restore evidence/plans/ca373h-plan.json --max-total-fee 2`. Three transactions were sent (1.7674932 XLM spent). Before transaction 4 the tool printed `Stopped before transaction 4: it could cost up to 0.6553974 XLM, 1.7674932 XLM is spent and the ceiling is 2.0000000 XLM.` and exited with code 2. Log: `ca373h-run1.log`.
2. Resume. Command `restore evidence/plans/ca373h-plan.json --max-total-fee 20`. Transactions 1 to 3 were skipped because their entries were live. Transactions 4 to 13 were sent, fee 5.3985564 XLM. Log: `ca373h-run2.log`.
3. Third run, same command. 0 transactions sent, fee 0. Log: `ca373h-run3.log`.

Hashes in the order sent (transactions 1 to 3 from step 1, 4 to 13 from step 2):

| # | Ledger | Result | Operation | Fee charged (stroops) | Hash |
|---|---|---|---|---|---|
| 1 | 5550316 | SUCCESS | RestoreFootprintOp | 5891644 | [`a4dd9220a5d6d93fd4dc9eeda9e951f12893f886b3e57bc39af1657f6c7e9d06`](https://stellar.expert/explorer/testnet/tx/a4dd9220a5d6d93fd4dc9eeda9e951f12893f886b3e57bc39af1657f6c7e9d06) |
| 2 | 5550320 | SUCCESS | RestoreFootprintOp | 5891644 | [`c17654a7905ac522a0342de86356b528e9c2d1927e4b034cdaac1cc55f88a84b`](https://stellar.expert/explorer/testnet/tx/c17654a7905ac522a0342de86356b528e9c2d1927e4b034cdaac1cc55f88a84b) |
| 3 | 5550324 | SUCCESS | RestoreFootprintOp | 5891644 | [`8cd8c93b9dd2bda336a2c98d5d40c07cedcf3b36aa231213dff80e93202a4079`](https://stellar.expert/explorer/testnet/tx/8cd8c93b9dd2bda336a2c98d5d40c07cedcf3b36aa231213dff80e93202a4079) |
| 4 | 5550335 | SUCCESS | RestoreFootprintOp | 5891644 | [`feab4194f7779e4af05fc189cfbb710a49af971330f77c4caff050d9fae4c1fb`](https://stellar.expert/explorer/testnet/tx/feab4194f7779e4af05fc189cfbb710a49af971330f77c4caff050d9fae4c1fb) |
| 5 | 5550340 | SUCCESS | RestoreFootprintOp | 5891644 | [`6c8310a1aca326a386e62e7294342b30f4d98f046f2b1df77df5e9549513d404`](https://stellar.expert/explorer/testnet/tx/6c8310a1aca326a386e62e7294342b30f4d98f046f2b1df77df5e9549513d404) |
| 6 | 5550345 | SUCCESS | RestoreFootprintOp | 5891644 | [`d93ec7dee976288b7755df61bdac9fa415df8f25c94a2e95e99f0cdfbf752172`](https://stellar.expert/explorer/testnet/tx/d93ec7dee976288b7755df61bdac9fa415df8f25c94a2e95e99f0cdfbf752172) |
| 7 | 5550347 | SUCCESS | RestoreFootprintOp | 5529387 | [`3656712ad9505d7aed066830d1be3619d605a4f18fc185d9a9b665b929aae000`](https://stellar.expert/explorer/testnet/tx/3656712ad9505d7aed066830d1be3619d605a4f18fc185d9a9b665b929aae000) |
| 8 | 5550352 | SUCCESS | RestoreFootprintOp | 5267063 | [`38122eb57741ee3462c4de103e5ae75dc8c838bccdb41e41e573d793ba87d40f`](https://stellar.expert/explorer/testnet/tx/38122eb57741ee3462c4de103e5ae75dc8c838bccdb41e41e573d793ba87d40f) |
| 9 | 5550357 | SUCCESS | RestoreFootprintOp | 5267063 | [`f8736394f081650e210b7e01e91b891c0149cae16856a66f0b526b346936da3a`](https://stellar.expert/explorer/testnet/tx/f8736394f081650e210b7e01e91b891c0149cae16856a66f0b526b346936da3a) |
| 10 | 5550360 | SUCCESS | RestoreFootprintOp | 5267063 | [`92e986b1611fbcde9b6cf51f05e83351a8657841c77911091fde788396af048a`](https://stellar.expert/explorer/testnet/tx/92e986b1611fbcde9b6cf51f05e83351a8657841c77911091fde788396af048a) |
| 11 | 5550363 | SUCCESS | RestoreFootprintOp | 5267063 | [`1326d44aa61581d9ae215c97d2b25dabbb16040c162d6c7873cd8f8173ab3833`](https://stellar.expert/explorer/testnet/tx/1326d44aa61581d9ae215c97d2b25dabbb16040c162d6c7873cd8f8173ab3833) |
| 12 | 5550364 | SUCCESS | RestoreFootprintOp | 5267063 | [`24a03a4664cbe171a3ebff895d8832bca20446ae017987dafc4c5fa29cc008ce`](https://stellar.expert/explorer/testnet/tx/24a03a4664cbe171a3ebff895d8832bca20446ae017987dafc4c5fa29cc008ce) |
| 13 | 5550367 | SUCCESS | RestoreFootprintOp | 4445930 | [`3af3e7c74cfcdac063a18dad1d38cac7df6f05418965cb18373223e1f6cb3c6e`](https://stellar.expert/explorer/testnet/tx/3af3e7c74cfcdac063a18dad1d38cac7df6f05418965cb18373223e1f6cb3c6e) |

## Smoke contract CA2LX

Contract: `CA2LXVZE4S3VNTS5PNONBZDJ2H4OVHDEZP2KIPHKGHAFQTUXD7HR7VSL`

Plan JSON: `evidence/plans/ca2lx-plan.json`. Plan: 54 data keys, 56 entries, all archived, 1 transaction, planned fee 3.6758759 XLM. Restore with `--max-total-fee 20` sent 1 transaction, fee charged 3.2019712 XLM.

| # | Ledger | Result | Operation | Fee charged (stroops) | Hash |
|---|---|---|---|---|---|
| 1 | 5550272 | SUCCESS | RestoreFootprintOp | 32019712 | [`7c15c5659996bff7469ca69b4e4921f8e910ab5ed9394146b03da83052704b9c`](https://stellar.expert/explorer/testnet/tx/7c15c5659996bff7469ca69b4e4921f8e910ab5ed9394146b03da83052704b9c) |

## Notes

- The StellarExpert list can be incomplete, and the tool says so on every `--from-explorer` plan. The second runs sending 0 transactions show that no archived entry from the list was left behind.
- The restore transactions were submitted by the tool as built in the merged PR. No code change was needed during this run.
- Mainnet evidence (LV-03 and LV-04) is not part of this file.
