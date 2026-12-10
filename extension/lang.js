// Eklenti dili: tarayıcı Türkçe ise Türkçe, değilse İngilizce. Metinler Türkçe yazılır, T() çevirir.
const LANG = /^tr\b/i.test(navigator.language || '') ? 'tr' : 'en';
const EN = {
  'Bağlı değil': 'Not connected',
  'Bağlı': 'Connected',
  'Bağlı (sadece izleyici)': 'Connected (viewer only)',
  'Bağlanamadı': 'Could not connect',
  'Kontrol ediliyor…': 'Checking…',
  'Bağlan': 'Connect',
  'Sitelere erişim izni ver': 'Allow access to sites',
  'Odayı değiştir': 'Change room',
  'Odaya gönder': 'Send to room',
  'Odaya gönder ({a})': 'Send to room ({a})',
  'Bunu gönder': 'Send this',
  'Gönderiliyor…': 'Sending…',
  'Gönderildi. Sunucu linkleri inceliyor; sonucu odadaki bildirimlerden izleyebilirsin.': 'Sent. The server is checking the links; follow the result in the room’s notifications.',
  'Bu sekmeyi açık tutarsan bağlantı kendiliğinden tazelenir.': 'Keep this tab open and the link stays fresh on its own.',
  'Akış (m3u8)': 'Stream (m3u8)',
  'Video dosyası': 'Video file',
  'Altyazı': 'Subtitle',
  'gizli': 'hidden',
  'gömülü': 'embedded',
  'Sayfanın bellekte oluşturduğu playlist': 'Playlist built in page memory',
  'Bu bir oda bağlantısı değil': 'This is not a room link',
  'Bağlantıda oda kodu yok (…/r/ODA biçiminde olmalı)': 'The link has no room code (it should look like …/r/ROOM)',
  'Sunucu {a} döndü': 'The server returned {a}',
  'Oda kurucusu sen değilsin ya da bağlantıda kurucu izni yok. Kurucunun "Eklenti bağlantısı"nı kullan.': 'You are not the room host, or the link has no host permission. Use the host’s “Extension link”.',
  'Açık başka bir oda var ({a}). Ona göndermek için o odanın eklenti bağlantısını yapıştır.': 'Another room is open ({a}). To send there, paste that room’s extension link.',
  'Oda bulunamadı (sunucu yeniden başlamış olabilir)': 'Room not found (the server may have restarted)',
  'Gönderilecek video yok': 'No video to send',
  'Giriş gerekli': 'Login required',
  'Video eklemeyi sadece oda kurucusu yapabilir: odadaki "Eklenti bağlantısı"nı kopyala': 'Only the room host can add videos: copy the room’s “Extension link”',
};
// HTML içeren sabit paragraflar
const EN_HTML = {
  setupHelp: 'In the room, press <b>Copy extension link</b> under <b>Add video → Send it from your own browser</b> and paste it here.',
  empty: 'No video seen in this tab yet. Start the video on the page (pass any check yourself), then open this popup again.',
  permHelp: 'Firefox has not yet allowed this extension to see video requests on sites. Without it, no video will be listed.',
  pickHelp: 'The server picks the longest, highest-resolution one of what you send. For a specific video press <b>Send this</b> next to it.',
};
function T(s, ...args) {
  const out = LANG === 'en' ? EN[s] || s : s;
  return out.replace(/\{([a-z])\}/g, (_, k) => args[k.charCodeAt(0) - 97] ?? '');
}
function localizePage() {
  document.documentElement.lang = LANG;
  if (LANG !== 'en') return;
  document.querySelectorAll('[data-t]').forEach((el) => (el.textContent = T(el.textContent.trim())));
  document.querySelectorAll('[data-th]').forEach((el) => (el.innerHTML = EN_HTML[el.dataset.th]));
}
