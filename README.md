# Klasik Okey Online

İki gerçek oyuncunun telefon tarayıcısından 4 haneli oda koduyla bağlanıp kalan koltukların botlarla dolduğu, sunucu otoriter klasik 106 taşlı Okey oyunu.

## Özellikler
- **Sunucu Otoriter Mimari:** Tüm taş dağıtımı, sıra takibi, per/çift doğrulama, puanlama ve bot kararları Node.js sunucusunda çalışır. Her oyuncuya yalnızca kendi taşları gönderilir.
- **Oda Sistemi:** 4 haneli oda kodu ile **Tekli** veya **Eşli (2v2)** mod. Eşli modda gerçek oyuncular karşılıklı oturur.
- **Bağlantı Koruması:** Kopan oyuncunun yerine geçici bot oynar; aynı oda kodu ve isimle geri dönüldüğünde el kaldığı yerden devam eder. Odada gerçek oyuncu kalmazsa oda 10 dakika sonra silinir.
- **Mobil Öncelikli Arayüz:** Tek `public/index.html` dosyası; yatay/dikey ekran uyumlu, sürükle-bırak ve dokun-dokun destekli 2 sıralı ıstaka.

## Dosya Yapısı
- `server.js` — Express + Socket.IO sunucusu ve oda/bağlantı yönetimi
- `game.js` — 106 taşlı Okey kuralları, per/çift kontrolü ve puanlama
- `bot.js` — Bot karar algoritması (zorluk seviyesi parametreli)
- `public/index.html` — Framework'süz tek dosya istemci arayüzü
- `package.json` — Bağımlılıklar ve başlatma betiği

## Yerel Kurulum
```bash
npm install
npm start
```
Tarayıcıdan `http://localhost:3000` adresini açın.

## Render ile Ücretsiz Dağıtım
1. Projeyi bir GitHub deposuna yükleyin.
2. [Render](https://render.com) panelinden **New > Web Service** seçin ve deponuzu bağlayın.
3. Ayarlar:
   - **Environment:** Node
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Instance Type:** Free
4. Render `PORT` ortam değişkenini otomatik atar. Deploy tamamlandığında verilen `.onrender.com` bağlantısını iki telefondan açarak oynayabilirsiniz.

## Railway ile Ücretsiz Dağıtım
1. Projeyi GitHub'a yükleyin.
2. [Railway](https://railway.app) üzerinden **New Project > Deploy from GitHub repo** seçin.
3. Railway `package.json` içindeki `npm start` komutunu ve `PORT` değişkenini otomatik algılar.
4. **Settings > Networking > Generate Domain** adımıyla herkese açık bağlantıyı oluşturun.
