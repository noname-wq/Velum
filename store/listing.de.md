# Store listing: German

Translation of [`listing.en.md`](listing.en.md); change both together. Locale `de` on Firefox Add-ons.
The short description is `extDescription` in [`messages.json`](../public/_locales/de/messages.json).
Not reviewed by a native speaker yet; corrections are welcome.

## Description

```text
Velum blockiert Werbung, Tracker und Störendes leise und schnell und erklärt, was es getan hat. Keine Telemetrie, keine Konten, keine „akzeptable Werbung“ und keine Aufforderungen zum Upgrade oder zum Spenden. Kostenlos und quelloffen (GPL-3.0).

VON GRUND AUF SCHNELL
• Die mitgelieferten Filterlisten (EasyList, EasyPrivacy, uBlock-Filter, AdGuard-Listen und weitere) werden vor jeder Version in fertige Blockierregeln übersetzt, damit Ihr Browser nicht die rohen Listen verarbeiten muss.
• Elemente werden sparsam ausgeblendet: Es gelten nur die Regeln, die eine Seite brauchen kann. So bleiben Seiten schlank.
• Kleine Skripte aus den Filterlisten entschärfen Videowerbung, Anti-Adblock-Sperren und Tracker, bevor die Skripte der Seite laufen.
• Tabs, die Seiten zu bekannten Werbeadressen öffnen, schließen sich von selbst. Links, die Sie anklicken, bleiben offen.

SCHUTZ, DER ZU JEDER WEBSITE PASST
• Vier Stufen, als Standard oder je Website: „Locker“ blockiert nur Anfragen; „Normal“ blendet auch Überreste aus; „Streng“ blockiert auch Schriften und Frames von Drittanbietern; „Abriegelung“ blockiert auch Skripte von Drittanbietern.
• Pausieren Sie jede Website mit einem Klick im Popup, dauerhaft oder nur für eine Weile.
• Blenden Sie ein Element aus oder pausieren Sie die Website per Tastenkürzel oder über das Kontextmenü.

WENN EINE WEBSITE NICHT FUNKTIONIERT
• „Website reparieren“ lädt die Seite mit teilweise ausgeschaltetem Schutz neu, fragt Sie, ob sie funktioniert, und grenzt die Ursache auf eine blockierte Adresse oder Funktion ein. Die Korrektur gilt nur für diese Website und lässt sich jederzeit rückgängig machen.
• Wirkt eine Seite defekt, schlägt das Popup diese Hilfe von selbst vor. Das wird auf Ihrem Gerät ermittelt und nie gemeldet.

COOKIE-BANNER
• Velum beantwortet Cookie-Banner mit „Alle ablehnen“ auf Websites mit einer bekannten Einwilligungsplattform (etwa 2100 Regeln) und blendet dann aus, was übrig bleibt. Es stimmt nie zu. Sie können dies überall oder im Popup je Website ausschalten.

MEHR PRIVATSPHÄRE
• Tracking-Parameter wie utm_source, fbclid und gclid werden aus Adressen entfernt, bevor die Seite lädt.
• Sendet das Signal Global Privacy Control, das Websites mitteilt, dass Sie dem Verkauf und der Weitergabe Ihrer Daten widersprechen.
• Links aus Suchergebnissen und sozialen Netzwerken, die über Weiterleitungen zur Klickverfolgung führen, öffnen direkt das Ziel.
• Links senden keine versteckten „Ping“-Anfragen mehr, und WebRTC lässt sich hinter Ihrem Proxy halten.
• Bevor Sie eine Website öffnen, die für Schadsoftware oder Phishing bekannt ist, erscheint eine Warnseite.
• Gefälschte „Bestätigen Sie, dass Sie ein Mensch sind“-Seiten, die Sie auffordern, einen Befehl in „Ausführen“ von Windows oder ein Terminal einzufügen, können bekannte Betrugsbefehle nicht in Ihre Zwischenablage legen.
• Private Fenster, in denen Sie Velum erlauben, werden in den Zählern und im Privatsphärebericht nicht erfasst.

ALLES SEHEN UND STEUERN
• Anfrageprotokoll: jede Anfrage eines Tabs, mit dem genauen Filter und der Liste hinter jeder Blockierung, dazu die Ausblendregeln und Skripte, die auf der Seite wirken. Auch als Bereich „Velum“ in den Entwicklerwerkzeugen.
• Element ausblenden: Zeigen Sie auf etwas auf einer Seite und blenden Sie es aus, mit Genauigkeitsregler und Rückgängig-Funktion.
• Privatsphärebericht: welche Unternehmen Ihnen diese Woche folgen wollten und auf wie vielen Websites, auf Ihrem Gerät ermittelt.
• Website-Anpassungen: einfache Schalter für YouTube Shorts, Empfehlungen und Kommentare, X-Trends und „Wem folgen?“, Pop-ups, Chat-Widgets, „In der App öffnen“-Banner, Benachrichtigungsanfragen und automatisch startende Videos.
• Meine Filter: Schreiben Sie eigene Filter in der Syntax von uBlock Origin oder AdGuard, mit Hervorhebung und Prüfung jeder Zeile, oder abonnieren Sie eine beliebige Liste über ihre Adresse.
• Melden Sie übersehene Werbung oder eine defekte Website den Betreuern der Filterliste; den Entwurf schreibt Velum. Nichts wird gesendet, bis Sie die Meldung selbst einreichen.
• Befehlspalette (Strg+K), Ersteinrichtung, helles und dunkles Design.
• Auf Deutsch, Englisch, Ukrainisch, Französisch, Spanisch, Portugiesisch (Brasilien), Niederländisch, Türkisch, Japanisch und vereinfachtem Chinesisch.

IMMER AKTUELL, IMMER IHRES
• Die Filterlisten werden zwischen den Versionen alle 6 Stunden über eine kleine Datei aktualisiert, die signiert ist und vor der Anwendung geprüft wird. Der Abruf enthält keine Kennungen und lässt sich ausschalten.
• Importieren Sie Ihre Filter, Listen und vertrauenswürdigen Websites aus einer Sicherung von uBlock Origin.
• Exportieren Sie Ihre Einstellungen in eine mit Passwort verschlüsselte Sicherung oder halten Sie sie über Ihr Browser-Konto synchron. Velum hat keinen Server.
• Organisationen können die Einstellungen von Velum über die Unternehmensrichtlinien des Browsers festlegen und sperren.

DATENSCHUTZ
Velum erhebt, überträgt, verkauft und teilt keine personenbezogenen Daten. Alles, was es aufzeichnet, etwa das Anfrageprotokoll und der Privatsphärebericht, bleibt auf Ihrem Gerät. Datenschutzerklärung (auf Englisch): https://github.com/noname-wq/Velum/blob/main/PRIVACY.md

Quellcode und Fehlermeldungen: https://github.com/noname-wq/Velum
```

## Screenshot captions

| File | Caption |
| --- | --- |
| `screenshot-1-popup.png` | Das Popup: was auf dieser Seite blockiert wurde, die Schutzstufe und Werkzeuge mit einem Klick |
| `screenshot-2-overview.png` | Die Übersicht von Velum |
| `screenshot-3-request-log.png` | Das Anfrageprotokoll nennt Filter und Liste hinter jeder Blockierung |
| `screenshot-4-privacy-report.png` | Der wöchentliche Privatsphärebericht, auf Ihrem Gerät ermittelt |
| `screenshot-5-lists.png` | Filterlisten im dunklen Design |
