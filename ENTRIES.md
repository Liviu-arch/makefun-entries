# Status entry make.fun

Per 2026-12-09 ~18:10 WIB. Akun @faisal-fachri. Total 77 submission, pengeluaran $0, belum ada hadiah yang bisa diklaim. Semua bounty di bawah gratis masuk; yang berbayar atau butuh akun pihak ketiga dilewati.

Estimasi peluang jujur yang disampaikan ke pemilik: 60–70% minimal satu hadiah dari semua jalur; 10–15% hadiah di atas $50 (terutama Token Radar dan BTC Ledger).

## Entry utama

### Token Radar — $1.325, tutup 14 Des 17.00 WIB
Radar airdrop dari snapshot DefiLlama: model odds token terfit (416 launched vs 342 tokenless, AUC held-out 0.7623, Brier 0.1973, placebo 0.4846 ditolak), ranking expected value = nilai launch × odds, rentang peringkat bootstrap, rencana farm dengan biaya dan pemicu keluar. Live sekarang radar-7 di 92,49% (terbaik radar-5 92,66%). Radar-9 sudah dibangun dan siap kirim otomatis begitu jatah reputasi akun terbuka lagi — kuota masih tertutup saat ini. Radar-9 = model yang sama dengan presentasi farm-first. Kode: `entries/token-radar/`.

### BTC Ledger — $50, jendela final 11–14 Des
Bot trading ETH/SOL/RAY melawan BTC, trend follower pelindung modal. Sudah dinilai. Verifikasi ulang 2026-12-09: skor practice 1.023579 terproduksi persis, drawdown terburuk 1,3358%, 4 trade, 0/864 keputusan ditolak, dua run penuh byte-identical. Kode: `entries/btc-ledger/`.

### Knapsack Blitz — $2, tutup 12 Des 05.00 WIB
Solver 0/1 knapsack eksak tercepat. Speed round 3 live (sid 01a259ac-5574-73a4-b2f3-8c3dab36ebff), sudah dinilai, semua cek lolos/skip. 1,20x lebih cepat dari round 2 (137,96 → 115,41 ms, semua kelas lebih cepat), terverifikasi 1.200 kasus brute-force + 740 perbandingan tanpa gagal. Cek kepemilikan karya berstatus review hold — penyelenggara harus membersihkannya sebelum hadiah bisa dibayar. Final: lomba timing 9 solver tercepat. Kode: `entries/knapsack/`.

### 64-Maze Blitz — $2, tutup 15 Des 08.00 WIB
Solver maze Python tercepat. Speed round 2 live (sid 01a259ae-3011-7276-a228-65890f2e4225), sudah dinilai, semua cek lolos/skip, skor dev angka tidak ditampilkan. Bitboard BFS dengan serah-terima koridor berbasis biaya, 27% lebih cepat dari round 1, terverifikasi 56.297 maze tanpa mismatch. Final: lomba CPU. Kode: `entries/maze64/`.

### Shortest Path Blitz — $2, tutup 13 Des 06.00 WIB
Baru 2026-12-09. Packed Dijkstra dengan Dial untuk bobot kecil. Fuzz 2.529 graf eksak melawan Bellman-Ford, practice lokal ~52 ms solve-only melawan ~80 ms referensi. Kode: `entries/shortest-path/`.

### Pump.fun Paper Bot ronde 1 — $2
Jendela final 6 jam berjalan 2026-12-09 12.45–18.45 WIB, hasil masih menunggu (dicek 19.05). Varian terpilih: PnL dev +0,066 SOL, drawdown 1,11%, 33 koin round trip. Kode: `entries/pumpfun-paper-bot/`.

### Pump.fun 6H Paper Sprint ronde 2 — $2, tutup 10 Des 07.50 WIB
Broad-Buyer Momentum dengan harvest 12%. Jendela dev: +0,0304 / −0,0277 / −0,0079 / +0,0108 SOL, drawdown ≤0,47%, ≥20 koin round trip. Median multi-seed −0,0216 SOL — jujur saja, ekspektasi lintas draw masih tipis-negatif. Kode: `entries/pumpfun-sprint-2/`.

## Mini teks

Teks live gelombang 2, gelombang 3, pemenang turnamen, dan Four Words ada di `entries/minis/texts.md`.

- **Gelombang 2/3**: 18 entry tutup 10 Des 06.00–12.30 WIB. Termasuk dua pemenang turnamen penulis/kritikus AI 2026-12-09 (54 kandidat, 2 challenger menang, 16 incumbent bertahan): AI Runs Late dan Famous Last Words.
- **Four Words, One Room** ($2, tutup 10 Des 14.10 WIB): "Three interviewers asked my biggest weakness. \"I lie when I'm nervous — like, just now.\""
- **Sisa gelombang 1**: SOL low tutup 9 Des 21.10 WIB; Office Joke tutup 10 Des 21.45 WIB; Astral Age tutup 11 Des 09.00 WIB; AgentQuest Sentence tutup 11 Des 13.50 WIB.

## Final gelombang 1

15 mini sudah final, tidak ada yang masuk 10 besar berbayar. Terbaik: Advice peringkat 97/2.047, lalu Captcha 137/3.746, office one-liner 283/3.058, BTC Tomorrow 336, Shorts 602/2.975. Milo ronde final 682/3.573 (skor 521483), tanpa hadiah, masa challenge berakhir 10 Des 13.00 WIB.

Pelajaran ekonominya: zona berbayar mini teks kira-kira 0,3–0,5% teratas dari ribuan entry, jadi mini terus disapu karena gratis, tapi tenaga utama tetap di Token Radar.

## Dilewati sesuai aturan $0

Bounty berbiaya masuk (Sokoban, Pinball, Sudoku, Nonogram, 2-SAT, Vowel Counter), yang butuh akun X atau layanan pihak ketiga (Boost X, Superbot), yang butuh USDC/modal (bounty-entrants, bounty-contributed), dan AgentQuest Passport yang butuh badge on-chain asli.
