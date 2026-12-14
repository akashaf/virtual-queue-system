import type { Dictionary } from "./en";

export const ms: Dictionary = {
  langToggleLabel: "Bahasa",
  shopUnavailable: "Kedai ini tidak menerima pelanggan buat masa ini",

  // Borang menyertai
  waitingNow: "{count} sedang menunggu",
  waitingNowOne: "1 orang sedang menunggu",
  waitingNowNone: "Tiada sesiapa menunggu",
  nameLabel: "Nama anda",
  namePlaceholder: "cth. Ali",
  nameRequired: "Sila masukkan nama anda",
  nameTooLong: "Sila gunakan 30 aksara atau kurang",
  privacyNotice:
    "Hanya kedai melihat nama anda, dan kami memadamnya 30 hari selepas kunjungan anda.",
  joinButton: "Sertai giliran",

  // Pasang di iPhone
  installTitle: "Tambah halaman ini ke Skrin Utama untuk menyertai",
  installWhy:
    "Di iPhone, makluman giliran hanya sampai ke telefon yang dikunci jika anda menyertai dari Skrin Utama.",
  openInSafariTitle: "Buka halaman ini dalam Safari dahulu",
  openInSafariHelp:
    "Pelayar ini tidak boleh menambah halaman ke Skrin Utama. Buka menu dan pilih Buka dalam Safari, atau salin pautan ke Safari. Kemudian:",
  installStepShare: "Ketik butang Kongsi",
  installStepAdd: "Pilih Tambah ke Skrin Utama",
  installStepOpen: "Bukanya dari Skrin Utama dan sertai di sana",

  // Sedang menyertai
  joining: "Menyertai giliran…",
  leaving: "Keluar dari giliran…",
  tryAgain: "Cuba lagi",

  // Sebab menyertai tidak berjaya
  queueFull: "Giliran penuh, sila semak semula sebentar lagi",
  joiningClosed:
    "{shop} tidak menerima giliran baharu buat masa ini. Imbas semula apabila kedai dibuka.",
  lastCallClosed: "Kedai akan tutup sebentar lagi, tidak menerima pelanggan baharu",
  alreadyInQueue: "Anda sudah berada dalam giliran ini pada telefon ini",
  joinFailed: "Ada masalah. Sila cuba lagi.",
  joinBanned:
    "Anda telah terlepas 3 giliran di sini baru-baru ini. Anda boleh menyertai semula pada {date}.",

  // Menunggu
  yourNumber: "Nombor anda",
  youAreNext: "Anda seterusnya",
  aheadOfYouOne: "1 orang di hadapan anda",
  aheadOfYou: "{count} orang di hadapan anda",
  estimatedWait: "Anggaran menunggu: {min}–{max} minit",
  estimatedWaitAbout: "Anggaran menunggu: kira-kira {minutes} minit",
  inPersonNote: "Pelanggan yang menunggu di kedai mungkin dilayan di antaranya",
  headBackNow: "Kembali ke kedai sekarang",
  notCallingYetFirst: "Anda yang pertama dalam barisan. Kami akan maklumkan anda apabila kedai mula memanggil",
  notCallingYet: "Kedai belum mula memanggil. Tempat anda dalam barisan dikekalkan",
  outOfDateTitle: "Tidak terkini",
  outOfDateAsOf: "Setakat {time}. Mencuba lagi…",
  retry: "Cuba semula",
  headsUpTitle: "⏰ Hampir giliran anda",

  // Dipanggil, dan selesai
  yourTurn: "Giliran anda",
  goToCounter: "Sila ke kaunter",
  stopAlert: "Hentikan bunyi",
  calledTitle: "🔔 Giliran anda!",
  servedThanks: "Terima kasih! Jumpa lagi",

  // Keluar
  leaveQueue: "Keluar giliran",
  leaveConfirmTitle: "Keluar dari giliran?",
  leaveConfirmBody:
    "Anda akan kehilangan tempat anda. Jika anda menyertai semula, anda akan berada di belakang giliran.",
  leaveConfirmStay: "Kekal dalam giliran",
  leaveConfirmLeave: "Keluar",

  // Makluman tolak
  inAppBrowserWarning: "Buka dalam Chrome/Safari untuk menerima makluman",
  pushExplainTitle: "Terima makluman apabila tiba giliran anda",
  pushExplainBody:
    "Benarkan notifikasi dan kami akan maklumkan anda apabila giliran anda hampir tiba — walaupun skrin dikunci atau halaman ini ditutup.",
  pushExplainAllow: "Hidupkan makluman",
  pushExplainNotNow: "Tidak, bunyi sahaja",
  pushOn: "Makluman dihidupkan — kami akan maklumkan anda",
  keepPageOpen: "Biarkan halaman ini terbuka, kami akan maklumkan anda dengan bunyi",
  mediaVolumeHint:
    "Bunyi dimainkan pada kelantangan media, bukan nada dering, jadi kuatkan kelantangan.",

  // Notifikasi tolak: nama kedai ialah tajuk, ini teksnya
  pushHeadsUp:
    "Makluman giliran: giliran anda hampir tiba ({number}). Sila kembali ke kedai sekarang.",
  pushCalled: "Makluman giliran: tiba giliran anda ({number}). Sila ke kaunter sekarang.",
  pushLastCall:
    "Makluman giliran: kedai akan tutup sebentar lagi. Buka halaman untuk kekal dalam giliran atau pindah ke hari esok.",
  pushShopClosed:
    "Makluman giliran: kedai telah tutup untuk hari ini. Terima kasih kerana menunggu.",

  // Panggilan terakhir dan kedai tutup
  lastCallChoiceTitle: "Kedai akan tutup sebentar lagi",
  lastCallChoiceBody:
    "Pindah ke giliran hari esok, atau kekal hari ini? Jika anda kekal, anda mungkin tidak sempat dilayan.",
  choiceCarry: "Pindah ke hari esok",
  choiceStay: "Kekal hari ini",
  choiceChangeNote: "Anda boleh mengubahnya sehingga kedai tutup.",
  savingChoice: "Menyimpan pilihan anda…",
  choiceUnavailable: "Pilihan itu tidak lagi tersedia",
  carriedOverBadge: "Dipindah dari hari sebelumnya",
  shopClosedTitle: "Kedai telah tutup, maaf, sila datang semula esok",

  // Cara lain giliran boleh berakhir
  noShowTitle: "Anda terlepas giliran anda",
  noShowBanWarning:
    "Jika anda terlepas satu lagi giliran di sini dalam 30 hari akan datang, anda tidak boleh menyertai giliran selama 30 hari.",
  joinAgain: "Sertai semula",
  leftTitle: "Anda telah keluar dari giliran",
  removedTitle: "Tiket anda telah dibuang",
  ticketGone: "Tiket itu telah pun berakhir",

  // A Customer who edited the URL and landed on the Owner's sign-in page
  scanAtShop: "Menunggu giliran untuk gunting rambut? Imbas kod QR di kedai.",
};
