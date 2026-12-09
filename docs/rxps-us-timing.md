# RXPS timing on the US preset (SF7 / BW 62.5 kHz / CR5), Heltec V3 SX1262

Tsym = 2^7 / 62.5 kHz = 2.048 ms. Worst-case sender preamble = 16 symbols = 32.77 ms
(stock MeshCore ≤1.15 always sent 16; ≥1.16 sends 32 at SF≤8 – never assume 32).
Wake/settle (deaf) = TCXO delay 1600 µs + 1000 µs = 2.6 ms = 1.27 sym, counted inside the sleep.
Capture: SX1262 needs ~6 sym measured (PS18 bench), 8 sym per datasheet/RadioLib. Required margin ≥2 sym.

Rule (worst case: preamble starts the instant an RX window closes):
  sleep_total (incl. wake) + capture + margin ≤ preamble  →  catch = 16 − sleep_total ≥ 8 + 2 = 10 sym
Plus RX window ≥ catch so a straddling preamble always lands one full catch inside one window.
Header timer: SX1262 post-preamble reload chosen (R mod 64 trick, PS18 8315e60a) to cover a 32-sym
preamble + 4.25 sync + 8 header + 1 slack, so 32-symbol senders are covered too.

Level 11 (`lean`) keeps level 5's sleep (catch 11.2 symbols, the 0.2 pad, same tick snap)
and sizes the RX window as `preamble − 2 latch symbols − sleep` instead of the datasheet
2R+S timer guard. At SF7/BW62.5 that is sleep 9835 µs and RX ~18.8 ms, then ~19.0 ms
after the SX1262 R%64 reload. The catch rule still holds; lean relies on the measured
reload (already used for P32 senders on every level) rather than 2R+S for P16 headers.
With a 32-symbol profile, lean is identical to level 5. Fallback: `set radio.rxps level 5`.

| Level (P16) | sleep total | catch | margin vs 8 / vs 6 | RX window (eff) | verdict |
|---|---|---|---|---|---|
| 3 | 5.74 ms (2.80 sym) | 13.2 | 5.2 / 7.2 | 29.02 ms | lossless, small saving |
| 5 | 9.84 ms (4.80 sym) | 11.2 | 3.2 / 5.2 | 27.02 ms | lossless; fallback |
| **11 lean (default)** | **9.84 ms (4.80 sym)** | **11.2** | **3.2 / 5.2** | **19.02 ms** | **lossless; same catch as 5, shorter RX** |
| 6 (PS18 default) | 11.88 ms (5.80 sym) | 10.2 | 2.2 / 4.2 | 26.02 ms | lossless, thin margin |
| 7 | 13.93 ms (6.80 sym) | 9.2 | 1.2 / 3.2 | 25.02 ms | below 2-sym rule |
| 8 (max) | 15.98 ms (7.80 sym) | 8.2 | 0.2 / 2.2 | 24.02 ms | below rule |
| 9 overdrive | 20.48 ms (10 sym) | 6 | 0 vs measured | 17.02 ms | not guaranteed |
| 10 riskyWorkingMax | 20.93 ms | 5.8 | <0 | 17.02 ms | lossy (~2% by design) |
| any P32 level | 16–56 ms | <16 sym of a 16-sym preamble often 0 | – | – | lossy vs ≤1.15 senders |

Radio average at level 5 (SX1262 RX boosted ≈5.3 mA, sleep ≈1 µA, wake ≈1.5 mA):
(27.02·5.3 + 2.6·1.5 + 7.24·0.001) / 36.86 ms ≈ 4.0 mA vs 5.3 mA continuous → saves ≈1.3 mA.
Level 11 lean: (19.02·5.3 + 2.6·1.5 + 7.24·0.001) / 28.86 ms ≈ 3.6 mA (saves ≈1.7 mA).
Level 6 ≈ 3.7 mA (saves ≈1.6 mA). The short SF7 symbol makes the fixed 2.6 ms wake cost large,
so US savings are much smaller than PS18's SF8 EU bench figures.
