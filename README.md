# WTB-03 Packer

Statische Webapp zum Anhören von Serum-Wavetables und zum Zusammenstellen von
**WTB-03-Paketen** (bis zu acht Wavetables pro Sample-Slot) für die
Machinedrum-UW-Maschine WTB-03 (MDS, MDX X.20). Läuft vollständig im Browser
und benötigt keinen Server: die Dateien bleiben auf dem eigenen Rechner.

**Browser:** Chrome oder Edge (File System Access API, Web MIDI mit SysEx).

## Bedienung

- **Serum-Wavetables (oben links):** Ordner wählen, z. B. `Serum Stuff/Tables`.
  Unterordner und Tables werden aufgelistet, die Suche filtert.
- **Ansicht (oben Mitte):** Metadaten, Frame-Folge (bei mehr als 16 Frames die
  ersten und letzten 8, dazwischen die Lücke) und die aktuelle Welle.
  **Anhören** spielt einen Sweep 0→127→0 so, wie WTB-03 ihn erzeugt:
  256-Sample-Perioden, POS in 128 Stufen, keine Phaseninterpolation,
  32-Sample-Überblendung und eine genäherte Ladeverzögerung.
  PTC1 entspricht dem Regler der Maschine, Sweep ist die Dauer eines Durchgangs.
- **max. Frames:** Obergrenze bei der Umwandlung (Tables mit weniger Frames
  behalten ihre Anzahl). Weniger Frames = kleineres Paket.
- **WTB-03-Pakete (unten links):** Ordner mit Paketen wählen (Lesen und Schreiben).
- **Paket (unten Mitte):** *Neu*, *Hinzufügen* (gewählten Serum-Table in den
  markierten leeren oder nächsten freien Eintrag), *Löschen* (Eintrag wird leer
  und stumm), *nach oben/unten*. Jede Änderung speichert sofort
  `NAME.wav`, `NAME.syx` und `NAME.json`. Die Größenanzeige warnt oberhalb von
  102.912 Samples, dem größten bisher auf der MKI geprüften Slot.
- **SysEx senden:** MIDI-Ausgang und -Eingang wählen. Übertragung per Sample Dump
  Standard mit Handshake: ACK für jedes Paket (auch das letzte), WAIT verlängert
  die Wartezeit ohne erneutes Senden, NAK wiederholt (höchstens zweimal),
  CANCEL bricht ab, fremde Antworten werden ignoriert. *Abbrechen* sendet CANCEL.
  Der gewählte ROM-Slot der **aktuell geladenen Samplebank** wird ersetzt.

## Zuordnung auf der Maschine

WAVE 0–127: Slot = WAVE / 8 (ROM1–16), Eintrag = WAVE mod 8.
ROM2 enthält also WAVE 8–15. Leere Einträge sind stumm. Ein gewöhnlicher
WTB-03-Einzeltable (ohne Paketheader) erscheint als Eintrag 0 seines Slots.

## Format WTB-03 PACK v1

Mono-PCM16, 32 kHz (für die Wiedergabe unerheblich). Samples 0–255 sind der
Header: 224 Bits, je ein Sample pro Bit (+24576 = 1, −24576 = 0; gelesen wird
nur das Vorzeichen), 14 Wörter à 16 Bit, höchstwertiges Bit zuerst:
`0x5733 0x504B` („W3PK“), Version 1, acht Framezahlen (0–128), S1 = Summe aus
Version und Framezahlen, S2 = Summe der laufenden Summen, 0. Danach folgen die
Einträge 0–7 lückenlos mit je Framezahl × 256 Samples. Länge = 256 × (1 + Σ Frames).

Umwandlung: Harmonische 1–127 je Quellframe, lineare Überblendung der
Koeffizienten beim Umrechnen der Frameanzahl (Endframes bleiben exakt),
256-Punkt-Rücktransformation, gemeinsame Verstärkung je Table auf 90 % Spitze.

## Entwicklung

```powershell
node --test
```

Prüft Paketformat und SysEx-Handshake (gültige und beschädigte Daten,
Timeout, WAIT, NAK, fremde Antworten, finales ACK, Abbruch).
`tests/cli.mjs` dient dem Abgleich mit den Python-Referenzwerkzeugen des
Entwicklungsprojekts (WAV-Leser, Umwandlung und SysEx bytegleich).

Lokal starten (ES-Module und AudioWorklet brauchen HTTP):

```powershell
python -m http.server 8000
```

und `http://localhost:8000/` in Chrome öffnen.

## Veröffentlichen auf GitHub Pages

Online: <https://minimal3734.github.io/wtb-03-packer/> (Repository
[minimal3734/wtb-03-packer](https://github.com/minimal3734/wtb-03-packer)).
Änderungen in diesem Ordner committen und `git push`; Pages baut automatisch neu.

Ordnerinhalt in ein Repository legen, *Settings → Pages → Deploy from a branch*,
Branch `main`, Ordner `/ (root)`. Die Seite enthält keine Wavetables,
Firmware oder ROM-Daten.

Status: Entwicklungsstand. Nicht auf Machinedrum-Hardware geprüft.
