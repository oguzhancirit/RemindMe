# RemindMe

Telefonunun ana ekranına ekleyebileceğin, basit ve modern bir hatırlatıcı web uygulaması (PWA).

- **"What do you want to remember?"** sorusuna yazıyorsun, saat(ler)i seçiyorsun.
- **Günde birden fazla saat**: tek tek ekle veya "3× a day" (09:00 · 14:00 · 20:00).
- **Ne sıklıkla**: her gün · haftanın seçili günleri · ayın seçili günleri (1, 15, 31…) · belirli tarihler.
- **Ne kadar süre**: 1 hafta · bu ay sonuna kadar · 1 ay · bu yıl sonuna kadar · 1 yıl · süresiz · özel tarih.
- **Dikkat çekme**: uygulama kapalıyken bile push bildirimi (kilit ekranında, titreşimli, kendiliğinden kapanmaz),
  "Done" / "Snooze 10 min" butonları; uygulama açıksa tam ekran uyarı + titreşim + ses.

## Nasıl çalışıyor

```
Telefon (PWA) ──senkron──▶ Cloudflare Worker ──(her dakika cron)──▶ Web Push ──▶ Telefon bildirimi
```

Bir web uygulaması kapalıyken kendi kendine bildirim zamanlayamaz, bu yüzden küçük bir sunucu gerekir.
Cloudflare Workers'ın **ücretsiz** planı yeterli: her dakika çalışan cron, hatırlatıcıları KV'de tutar
ve zamanı gelenleri Web Push ile gönderir. Uygulama dosyaları da aynı Worker'dan servis edilir.

```
public/            PWA (index.html, app.js, styles.css, sw.js, manifest, icons)
public/fx.js       animasyonlar (Motion: arc, animateLayout, yay/spring)
public/fonts/      Inter Tight + JetBrains Mono (OFL lisanslı, uygulamayla birlikte servis edilir)
public/schedule.js zamanlama mantığı (hem tarayıcı hem sunucu kullanır)
src/worker.js      API + dakikalık cron
src/webpush.js     bağımlılıksız Web Push (VAPID + aes128gcm şifreleme)
test/              birim testleri  (npm test)
```

## Kurulum (bir kerelik, ~5 dakika)

Gerekenler: Node.js 20+ ve ücretsiz bir [Cloudflare](https://dash.cloudflare.com/sign-up) hesabı.

```bash
npm install
npx wrangler login
```

KV deposunu oluştur, çıkan `id`'yi `wrangler.jsonc` içindeki `REPLACE_WITH_YOUR_KV_ID` yerine yapıştır:

```bash
npx wrangler kv namespace create REMINDERS
```

Push anahtarlarını üret ve Worker'a gizli değişken olarak kaydet:

```bash
npm run vapid
```

```bash
npx wrangler secret put VAPID_PUBLIC_KEY
```

```bash
npx wrangler secret put VAPID_PRIVATE_KEY
```

(`wrangler.jsonc` içindeki `VAPID_SUBJECT` değerini kendi `mailto:` adresinle değiştir.) Sonra yayınla:

```bash
npm run deploy
```

Çıktıda `https://remindme.<hesabın>.workers.dev` adresi görünür.

> Motion kütüphanesi deploy sırasında `public/vendor/motion.js` olarak paketlenir, `public/` klasörü de `scripts/bundle-assets.mjs` ile Worker koduna gömülür
> (`src/assets.gen.js`, git'e eklenmez).

**Canlı adres:** https://remindme.ozicirit9.workers.dev

## Telefona ekleme

**iPhone (iOS 16.4+)**: Safari'de adresi aç → Paylaş → **Ana Ekrana Ekle** → uygulamayı **ana ekrandaki
ikondan** aç → "Enable" ile bildirim izni ver. (iOS, bildirimlere sadece ana ekrana eklenmiş uygulamada izin verir.)

**Android**: Chrome'da aç → menü → **Uygulamayı yükle / Ana ekrana ekle** → bildirim izni ver.

Ayarlar (⚙︎) → **Send test notification** ile kontrol et; telefonu kilitleyip bildirimin geldiğini gör.

## Titreşim hakkında

- **Android**: bildirimler özel bir titreşim deseniyle gelir, uygulama açıksa tekrarlı titreşim + ses çalar.
- **iPhone**: Apple web uygulamalarına özel titreşim izni vermez; bildirim, telefonun kendi bildirim
  sesi/titreşimiyle gelir. Ayarlar → Bildirimler → RemindMe'den sesi ve "Kalıcı" banner stilini açman önerilir.

## Geliştirme

```bash
npm test
```

```bash
npm run dev
```

`npm run dev` için proje köküne `.dev.vars` dosyası oluştur (`VAPID_PUBLIC_KEY=...`, `VAPID_PRIVATE_KEY=...`).
Cron'u elle tetiklemek: `curl "http://localhost:8787/cdn-cgi/handler/scheduled?cron=*+*+*+*+*"`.

Not: Sunucu yoksa uygulama "Offline mode"a geçer ve hatırlatıcılar sadece uygulama açıkken çalışır.

## Üçüncü taraf bileşenler

- React Bits (https://reactbits.dev) — Holo Mosaic, Line Spiral, Electric Border, Spring Check, Prompt Bar, Folder.
  Telif © David Haz, MIT + Commons Clause. WebGL bileşenleri vanilla JS'e aktarıldı (render kodu aynı);
  Folder orijinal haliyle `src/reactbits/` altında durur ve React ile `public/vendor/folder.js` olarak paketlenir.
- Kokonut UI Stay Picker (takvim düzeni), Motion (animasyonlar), Hugeicons Tick02, Inter Tight / JetBrains Mono fontları.

## Hatırlatıcı ekleme

- **Prompt Bar**: yaz ve gönder. Gün/saat seçmezsen not olarak kaydedilir.
- **+ / Day / Time / Repeat** alttan açılan ekleme sayfasını açar: hızlı seçimler (30 dk / 1 saat / 2 saat sonra,
  bu akşam, yarın 09:00), haftalık gün şeridi ve ay görünümü, saat çarkı (o günkü diğer hatırlatıcılarla),
  tekrar (her gün / haftalık / aylık + süre) ve ısrar (Off / 5 / 10 / 15 dk).
- **🎤 Sesli**: "gün + saat + isim" söyle — örn. *"Çarşamba için 16:50 iş toplantısı kaydet"*,
  *"Remind me tomorrow at 9 to call mom"*. Saat de anlaşıldıysa hemen oluşturulur (Geri al ile);
  eksikse ekleme sayfası dolu açılır. Konuşma tanıma yoksa klavyenin 🎤 dikte tuşu kullanılır.
  Ayrıştırıcı: `public/voice.js`, testler: `test/voice.test.js`.

## Senkronizasyon

Telefon ve sunucu hatırlatıcıları **kayıt bazında birleştirir** (en yeni düzenleme kazanır); silinenler
"tombstone" olarak tutulur ki eski bir kopya onları geri getirmesin. Günü geçmiş tek seferlik hatırlatıcılar,
tekrarlanmayan takvim etkinlikleri ve bitiş tarihi geçmiş tekrarlar otomatik kaldırılır.

## Kod yapısı

Sunucu (`src/`): `worker.js` (yönlendirme + dakikalık tetik), `store.js` (Durable Objects: cihaz başına
`DeviceStore`, cihaz listesi `Registry`), `logic.js` (eşitleme ve bildirim kuralları, Cloudflare'siz — testli),
`webpush.js`.

Uygulama (`public/`): `app.js` (açılış, ekranlar), `state.js` (durum, yerel kayıt, eşitleme — arayüze
bağımlı değil), `ui.js` (DOM ve biçim yardımcıları), `composer.js` (Prompt Bar ve ekleme sayfası),
`voice-ui.js` + `voice.js` (sesli giriş), `list.js` (klasörler, kartlar, tikler), `alerts.js` (bildirim izni,
uygulama içi uyarı), `settings.js`, `calendar.js`, `schedule.js` (istemci ve sunucunun ortak zamanlama kuralları).
