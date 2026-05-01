# SmartChat Session Tagger — Chrome Extension

## Kurulum (5 Adım)

### 1. Chrome'da Developer Mode Aç
- Chrome'da adres çubuğuna `chrome://extensions` yaz
- Sağ üst köşedeki **"Developer mode"** toggle'ını **ON** yap

### 2. Extension'ı Yükle
- **"Load unpacked"** butonuna tıkla
- Açılan dosya seçicide şu klasörü seç:
  ```
  /Users/user/.gemini/antigravity/scratch/smartchat-session-tagger/
  ```
- **"Select"** (veya "Open") tıkla

### 3. Extension Hazır!
- Chrome araç çubuğunda **SmartChat Session Tagger** ikonunu göreceksin
- İkonu sabitlemek için: Extensions (🧩) → SmartChat Session Tagger → Pin

---

## Kullanım

### Gerekli Sekmeler
Taramayı başlatmadan önce Chrome'da şu iki sekmenin açık olması gerekiyor:

| Sekme | URL |
|---|---|
| **Log Explorer** | `console.cloud.google.com/logs/...` |
| **Conversational Agents** | `conversational-agents.cloud.google.com/...` |

> **Not:** Log Explorer'da "Token limit exceeded" sorgusu zaten çalıştırılmış olmalı.

### Adımlar
1. İki sekmeyi aç (Log Explorer + Conversational Agents)
2. Extension ikonuna tıkla → popup açılır
3. Dropdown'lardan doğru sekmeleri seç (genellikle otomatik seçilir)
4. **"Taramayı Başlat"** butonuna tıkla
5. Aktivite log'unu izle — işlem tamamlandığında:
   - **"CSV İndir (N satır)"** butonu belirir
   - Butona tıkla → CSV otomatik indirilir

---

## Nasıl Çalışır?

```
Log Explorer            Conversational Agents
     │                          │
     ▼                          ▼
labels.agent_id   ←→   agent UUID (URL'den)
labels.session_id          brand adı
timestamp
     │
     ▼
CSV: Brand | Session ID | Date
```

**Temel mantık:**
- Her log kaydında `labels.agent_id` (UUID) var
- Conversational Agents'taki her agent'ın URL'si aynı UUID'yi içeriyor
- Extension bu iki kaynağı eşleştirerek session → brand bağlantısını kuruyor
- Conversation History araması yapmaya gerek yok → çok daha hızlı!

---

## CSV Çıktısı

```csv
Brand,Session ID,Date
Brand04 CasinoHub Agent,TD4WJLNHWZ-TE12XIJS1V,25.04.2026 21:13:58
brand07-smartchat,XY2ABCDEF-GH34IJKLMN,25.04.2026 22:05:11
...
```

---

## Sorun Giderme

| Sorun | Çözüm |
|---|---|
| Sekmeler dropdown'da görünmüyor | "Yenile" butonuna tıkla |
| "0 satır" sonuç | Log Explorer'da "Expand nested fields" butonuna manuel tıkla, sonra tekrar başlat |
| Tüm brand'lar "Unknown" | Conversational Agents sekmesindeyken önce agents listesine git (`/agents` sayfası), sonra taramayı başlat |
| Extension yüklenmiyor | manifest.json dosyasının doğru klasörde olduğundan emin ol |

---

## Dosya Yapısı

```
smartchat-session-tagger/
├── manifest.json         # Extension tanımı
├── background.js         # Koordinasyon ve CSV export
├── content_logs.js       # Log Explorer DOM scraper
├── content_agents.js     # Agent haritası oluşturucu
├── popup.html            # Kullanıcı arayüzü
├── popup.css             # Stiller
├── popup.js              # Popup mantığı
└── icons/
    └── icon128.png       # Extension ikonu
```
