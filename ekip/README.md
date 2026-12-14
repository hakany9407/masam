# Masam Ekip

Ekibinizin ortak sunucusunda çalışan, tarayıcıdan girilen kanban panosu. GitLab issue board'a benzer: projeler, sütunlar, işler, atamalar, etiketler, yorumlar ve iş geçmişi. Kullanıcıları, yetkileri ve proje atamalarını yönetici hesabı yönetir. Bir kişinin yaptığı değişiklik, panoyu açık tutan herkeste birkaç saniye içinde görünür.

Hiçbir dış servise bağlanmaz, ek paket indirmez. Tüm veri sunucudaki tek bir SQLite dosyasında durur.

## Neler var

- **Giriş ve hesaplar:** Herkes kendi kullanıcı adı ve parolasıyla girer. Hesabı yönetici açar; kişi sonra parolasını profil menüsünden değiştirir.
- **Yetkiler:**
  - *Yönetici:* tüm projeleri görür; kullanıcı ekler, devre dışı bırakır, parola sıfırlar; proje açar, arşivler, siler; kimin hangi projede olduğunu belirler.
  - Projedeki roller (yönetici her kişi için proje bazında seçer):
    - *Sorumlu:* işleri, sütunları ve etiketleri yönetir, herkesin işini silebilir.
    - *Geliştirici:* iş açar, düzenler, taşır, atar, yorum yazar.
    - *İzleyici:* panoyu yalnızca görür.
  - Üye, atanmadığı projeyi göremez.
- **Pano:** Sürükle bırak ile sütunlar arası taşıma, sütun başına iş sınırı (WIP), "bitti" sayılan sütun, sütunun “+” düğmesiyle hızlı iş ekleme, arama ve kişi, etiket ve "bana atananlar" süzgeçleri.
- **İş ayrıntısı:** Başlık, açıklama, atanan kişi, öncelik, bitiş tarihi, ağırlık, etiketler, yorumlar ve kimin ne zaman neyi değiştirdiğini gösteren geçmiş.
- **Bana atananlar:** Kişinin tüm projelerdeki açık işleri, tarihi yakın olan üstte.
- **Masam'dan içe aktarma:** Kişisel Masam uygulamasından alınan JSON dosyasındaki işler bir projeye aktarılır (Proje ayarları → Masam’dan içe aktar).
- **Yedek:** Yönetim sayfasından tüm verinin JSON yedeği indirilir.

## Kurulum

Sunucuda iki yoldan biri yeterli. Docker kuruluysa ya da kurulabiliyorsa **A** yolu en kolayı.

### Ubuntu sunucuda adım adım (önerilen)

Sunucuya SSH ile bağlanıp sırayla çalıştırın.

1. **Docker kurulu mu?**
   ```bash
   docker --version
   docker compose version
   ```
   İkisi de bir sürüm numarası yazıyorsa 3. adıma geçin. "command not found" ya da "docker: 'compose' is not a docker command" derse 2. adımı yapın.

2. **Docker'ı kurun** (Docker'ın resmi kurulum betiği; Docker Engine ve Compose eklentisini birlikte kurar):
   ```bash
   sudo apt-get update && sudo apt-get install -y curl git
   curl -fsSL https://get.docker.com -o get-docker.sh
   sudo sh get-docker.sh
   sudo usermod -aG docker $USER
   ```
   Son komuttan sonra SSH oturumundan çıkıp yeniden girin (böylece `sudo` yazmadan `docker` kullanabilirsiniz). Sonra 1. adımdaki iki komutla kontrol edin.

3. **Uygulamayı indirip başlatın:**
   ```bash
   cd /opt
   sudo git clone https://github.com/hakany9407/masam.git
   sudo chown -R $USER: masam
   cd masam/ekip
   docker compose up -d --build
   docker compose ps
   ```
   `docker compose ps` çıktısında `masam-ekip` satırında "Up" yazmalı.

4. **Güvenlik duvarı açıksa 8080'e izin verin:**
   ```bash
   sudo ufw status
   sudo ufw allow 8080/tcp     # yalnızca durum "active" ise gerekir
   ```

5. **Tarayıcıdan açın:** `http://SUNUCU-IP:8080` (sunucunun IP'sini `hostname -I` gösterir). Kurulum ekranında yönetici hesabınızı hemen oluşturun.

Sorun olursa günlükleri görmek için: `docker compose logs --tail 50` (`masam/ekip` klasöründeyken).

### A) Docker ile (Linux veya Windows sunucu)

1. Sunucuda Docker kurulu olsun (Linux'ta `docker --version` ile bakın; yoksa https://docs.docker.com/engine/install/ adresindeki adımları izleyin).
2. Bu klasörü sunucuya alın:
   ```bash
   git clone https://github.com/hakany9407/masam.git
   cd masam/ekip
   ```
3. Başlatın:
   ```bash
   docker compose up -d --build
   ```
4. Tarayıcıdan `http://SUNUCU-ADRESİ:8080` adresini açın. İlk açılışta **yönetici hesabını** oluşturun.

Sunucu yeniden başlasa da uygulama kendiliğinden açılır (`restart: unless-stopped`). Veri `masam-data` adlı Docker biriminde durur ve güncellemelerde silinmez.

### B) Docker olmadan, yalnızca Node.js ile

1. Sunucuya **Node.js 22.13 veya daha yeni** bir sürüm kurun (https://nodejs.org, "LTS"). `node --version` ile kontrol edin.
2. Bu klasörü sunucuya kopyalayın (git ile ya da zip olarak).
3. Klasörün içinde çalıştırın:
   ```bash
   node server.js
   ```
4. Tarayıcıdan `http://SUNUCU-ADRESİ:8080` adresini açıp yönetici hesabını oluşturun. Veri `ekip/data/` klasöründe tutulur.

Sürekli açık kalması için:

- **Linux (systemd):** `/etc/systemd/system/masam-ekip.service` dosyası oluşturun:
  ```ini
  [Unit]
  Description=Masam Ekip
  After=network.target

  [Service]
  WorkingDirectory=/opt/masam/ekip
  ExecStart=/usr/bin/node server.js
  Restart=always
  User=www-data
  Environment=PORT=8080

  [Install]
  WantedBy=multi-user.target
  ```
  Sonra `sudo systemctl enable --now masam-ekip`. (`WorkingDirectory` yolunu ve `User` adını kendi sunucunuza göre düzeltin; bu kullanıcının `data/` klasörüne yazabilmesi gerekir.)
- **Windows Server:** Görev Zamanlayıcı'da "Bilgisayar başlatıldığında" tetiklenen, `node.exe` programını `server.js` bağımsız değişkeniyle ve başlangıç klasörü olarak `ekip` klasörüyle çalıştıran bir görev oluşturun ("Kullanıcı oturum açmış olsun olmasın çalıştır" seçili olsun). Ayrıca Windows Güvenlik Duvarı'nda 8080 numaralı TCP bağlantı noktasına gelen bağlantılara izin verin.

## Ayarlar

Ortam değişkenleriyle değiştirilir (Docker'da `docker-compose.yml` içinde):

| Değişken | Varsayılan | Ne işe yarar |
|---|---|---|
| `PORT` | `8080` | Uygulamanın dinlediği bağlantı noktası |
| `HOST` | `0.0.0.0` | Yalnızca aynı makineden erişim için `127.0.0.1` |
| `DATA_DIR` | `./data` | Veritabanı klasörü |
| `COOKIE_SECURE` | `0` | Uygulamayı HTTPS arkasında yayınlıyorsanız `1` yapın |

## Güvenlik notları

- Uygulama kendi başına HTTP konuşur. Yalnızca şirket ağı veya VPN içinden kullanılacaksa bu yeterlidir. **İnternete açacaksanız** önüne HTTPS sağlayan bir ters vekil koyun (ör. Caddy: `caddy reverse-proxy --from pano.sirketiniz.com --to localhost:8080`) ve `COOKIE_SECURE=1` yapın.
- Kurulumdan hemen sonra yönetici hesabını oluşturun: ilk açan kişi yönetici olur.
- Parolalar scrypt ile karmalanarak saklanır. Aynı IP'den 15 dakikada 20 hatalı giriş denemesinden sonra giriş geçici olarak kilitlenir.
- Bir kişi ekipten ayrıldığında Yönetim → Düzenle → "Hesap etkin" kutusunu kaldırın; oturumları anında kapanır, geçmişteki yorumları ve işleri korunur.

## Yedekleme ve güncelleme

- **Yedek:** Yönetim sayfasındaki "Tüm verinin yedeğini indir" bağlantısı okunabilir bir JSON verir. Tam yedek için veritabanı dosyasını kopyalayın:
  - Docker: `docker cp masam-ekip:/data/masam-ekip.db ./yedek.db`
  - Node: `ekip/data/masam-ekip.db` (yanındaki `-wal` ve `-shm` dosyalarıyla birlikte, ya da uygulama kapalıyken)
- **Güncelleme:**
  ```bash
  cd masam && git pull
  cd ekip && docker compose up -d --build     # Docker
  # ya da Node ile: uygulamayı durdurup yeniden başlatın
  ```
  Veritabanı güncellemelerde korunur.

## Geliştirme

Bağımlılık yok. `node server.js` ile çalıştırın; `public/` altındaki dosyalar (HTML, CSS, JavaScript) doğrudan sunulur. Sunucu kodu `server.js`, istemci `public/app.js`.
