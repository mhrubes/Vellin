# Vellin

Desktopová aplikace (Electron) pro správu PC: dashboard se stavem systému, plánované vypnutí/restart/hibernace (i při zavřené aplikaci), správa procesů a služeb, role a práva uživatelů a protokol akcí. Rozhraní je v češtině, styl moderní (Bootstrap 5, světlý i tmavý režim).

## Funkce

- **Dashboard** – přehled, CPU/RAM/síť s grafy za poslední 3 minuty, disky, procesy s největší spotřebou RAM a vlastní úlohy. Karty jdou sbalit a přetahovat, pořadí i stav se pamatují. Nahoře je odpočet do nejbližší plánované akce.
- **Úlohy** – termín, opakování (denně/týdně), odškrtnutí „hotovo“, úprava a oznámení Windows v čase termínu.
- **Operace → Plánované vypnutí PC** – vypnutí, restart nebo hibernace v zadaný čas (kalendář, čas, „za X minut“), jednorázově nebo opakovaně (denně, po–pá, týdně). Plán lze zapsat do Plánovače úloh Windows, takže se provede i při zavřené aplikaci. Před akcí přijde upozornění a poběží 30s odpočet, který jde zastavit.
- **Operace → Správa PC** – procesy (ukončení), služby (start/stop/restart), spouštěné programy, zdraví disků a Windows Update (poslední aktualizace, čekající restart, vyhledání nových).
- **Nastavení → Systém** – autostart po přihlášení do Windows s prodlevou, skrytý start v liště, velikost okna (s restartem), automatické odhlášení při nečinnosti, upozornění a záloha nastavení (export/import).
- **Nastavení → Role** – hierarchie rolí s právy. Administrátor je kořen a má vždy všechno povoleno. Každá další role se odvozuje z rodičovské a nemůže mít víc práv. Odebrání práva se promítne do všech odvozených rolí.
- **Nastavení → Uživatelé** – přidávání uživatelů (jméno, heslo uložené jako scrypt hash, role), úprava práv a vynucená změna hesla při prvním přihlášení. Uživatel může mít jen práva své role nebo méně.
- **Nastavení → Protokol akcí** – kdo, kdy a co udělal (přihlášení, změny práv, plány, správa PC, záloha).
- Každý uživatel si může změnit vlastní heslo, automatické odhlášení má kruhový časovač v navbaru, všechny důležité akce mají potvrzovací okno a výsledek hlásí toast. Aplikace má ikonu v systémové liště.

## Spuštění

Požadavky: Windows 10/11, [Node.js](https://nodejs.org/) (LTS).

```powershell
npm install
npm start
```

Zavření okna aplikaci jen schová do lišty. Plány zapsané do Plánovače úloh Windows se provedou i po ukončení aplikace. Plány bez něj se provedou jen, když aplikace běží. Ukončit ji lze přes ikonu v liště.

### Zabalení do `Vellin.exe`

```powershell
npm run pack
```

Výsledek je ve složce `dist\Vellin-win32-x64` (složka `dist` se nepřidává do gitu). Instalátor zatím není.

## Přihlášení

V kódu ani v repozitáři žádné heslo není. Při prvním spuštění aplikace vyžádá nastavení hesla pro účet `ADMIN` a uloží ho jen jako solený hash (scrypt) do lokálního `system.json`. Jméno operátora se vždy převádí na velká písmena. Po 5 chybných pokusech se přihlášení na 30 s zablokuje. Zapomenuté heslo se resetuje smazáním položky `auth` v `system.json`.

## Práva

Katalog práv a výchozí role jsou v `permissions.json`. Práva se kontrolují v rozhraní i v hlavním procesu u každé změny (plány, role, uživatelé, nastavení, správa PC, záloha). Přihlášený uživatel má práva své role zúžená o případná omezení na úrovni uživatele.

## Data

Ukládají se do `%APPDATA%\vellin\`:

| Soubor | Obsah |
| --- | --- |
| `user.json` | preference uživatele: téma, pořadí a sbalení karet, velikost okna, čas odhlášení, upozornění, úlohy |
| `system.json` | systémové věci: autostart a prodleva, skrytý start, plány vypnutí, role, uživatelé a heslo ADMIN (hash) |
| `audit.json` | protokol akcí (posledních 2000 záznamů) |

Záloha z aplikace (Nastavení → Systém) neobsahuje heslo ADMIN ani plány. Uživatele s hashi hesel obsahuje jen na výslovné přání.

## Struktura

```
main.js            hlavní proces (okno, tray, plány, úložiště, přihlášení, IPC)
preload.js         most mezi hlavním procesem a rozhraním (contextBridge)
permissions.json   katalog práv a výchozí role
lib/               PowerShell (ps.js), Plánovač Windows (scheduler.js), správa PC (pc.js),
                   protokol (audit.js), časová logika opakování (time.js)
src/               rozhraní (index.html, renderer.js, style.css)
assets/            ikona aplikace
tools/make-icon.js generátor ikony: node tools/make-icon.js
```

## Vývoj

Pro automatické testy existují dvě proměnné prostředí, které se v běžném provozu nenastavují:

- `VELLIN_DRY_RUN=1` – plánovaná vypnutí/restarty se jen zapíšou do protokolu a skutečně se neprovedou.
- `VELLIN_TEST_DIALOG_PATH=<soubor>` – export a import zálohy přeskočí výběr souboru a použijí zadaný soubor.
