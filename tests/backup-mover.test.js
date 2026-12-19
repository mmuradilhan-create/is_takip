import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import {
  BACKUP_MOVER_FILE,
  BACKUP_STATUS_FILE,
  backupMoverSource,
} from "../scripts/backup-mover.js";
import { zipFiles } from "../src/zip-store.js";
import {
  createWindowsLauncher,
  windowHelperSource,
} from "../scripts/window-launcher.js";

const pwsh = process.env.PWSH;
const ID = "img-01234567-89ab-cdef-0123-456789abcdef";

test("the backup helper only takes ODAK's downloads and files, and stops with ODAK", () => {
  const source = backupMoverSource();
  assert.equal(BACKUP_MOVER_FILE, "ODAK-Yedek.ps1");
  assert.match(source, /odak-gunluk-yedek-/);
  assert.match(source, /FolderBrowserDialog/);
  assert.match(source, /odak-yedek-klasor-sec/);
  assert.match(
    source,
    new RegExp(`Join-Path \\$PSScriptRoot '${BACKUP_STATUS_FILE}'`),
  );
  assert.match(source, /OpenExisting\(\$prefix\+'\.Ready'\)/);
  assert.match(source, /\$prefix\+'\.Yedek\.'\+\$folderKey/);
  // Nothing but its own day files is ever deleted from the folder.
  const prune = source.slice(source.indexOf("Only ODAK's own day files"));
  assert.match(prune.slice(0, 400), /\$OdakDaily/);
});

test("both launchers and the window helper also start the backup helper", () => {
  assert.match(windowHelperSource(), /'ODAK-Yedek\.ps1'/);
  for (const mode of ["desktop", "widget"]) {
    const launcher = createWindowsLauncher(mode);
    assert.match(launcher, /'ODAK-Yedek\.ps1'/);
    // Started even when the window helper is late: the start comes after
    // the sizing-only Outlook block has closed.
    const outlook = launcher.indexOf("if ($sizingReady) { $outlook=");
    const backup = launcher.indexOf("$backup=Join-Path");
    assert.ok(outlook > 0 && backup > outlook);
    assert.match(launcher.slice(outlook, backup), /catch \{\} \} \}; $/);
  }
  // It lives as long as an ODAK window is open, not on the window helper.
  assert.match(backupMoverSource(), /function Test-OdakWindowOpen/);
  assert.match(backupMoverSource(), / \u00b7 Odak/);
});

test(
  "a downloaded day's backup opens into the folder once, keeping fourteen",
  { skip: !pwsh || !existsSync(pwsh) ? "PowerShell yok (PWSH)" : false },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "odak-yedek-"));
    writeFileSync(join(dir, BACKUP_MOVER_FILE), backupMoverSource());
    mkdirSync(join(dir, "dl"));
    mkdirSync(join(dir, "secilen"));
    const zip = await zipFiles([
      { name: "kayit-yedegi-2026-12-16.json", data: '{"version":1}' },
      {
        name: `resimler/2026-12/2026-12-16 - Toplantı - ${ID}.png`,
        data: new Uint8Array([1, 2, 3]),
      },
      { name: "../disari.txt", data: "x" },
      { name: "baska.txt", data: "x" },
    ]);
    writeFileSync(
      join(dir, "dl", "odak-gunluk-yedek-2026-12-16 (1).zip"),
      Buffer.from(await zip.arrayBuffer()),
    );
    writeFileSync(join(dir, "dl", "baska-indirme.zip"), "x");
    const folder = join(dir, "ODAK Yedek");
    const out = execFileSync(
      pwsh,
      [
        "-NoProfile",
        "-Command",
        `. '${join(dir, BACKUP_MOVER_FILE)}'
$folder=Get-OdakBackupFolder '${dir}' '${folder}'
foreach ($d in 1..15) { [IO.File]::WriteAllText((Join-Path $folder ('kayit-yedegi-2026-11-'+$d.ToString('00')+'.json')),'{}') }
$zips=Get-OdakDownloads '${join(dir, "dl")}' ([DateTime]::Now.AddMinutes(1))
$script:OdakChosenFolder=''
$picked=Get-OdakBackupFolder '${join(dir, "secilen")}' '${folder}' { param($start) '${join(dir, "Benim Yedek")}' }
[IO.File]::WriteAllText('${join(dir, "dl", "odak-yedek-klasor-sec (2).txt")}','')
$requests=Get-OdakFolderRequests '${join(dir, "dl")}'
$first=Import-OdakBackupZip $zips[0] $folder
$again=Import-OdakBackupZip $zips[0] $folder
[ordered]@{
  zips=$zips.Count; daily=$first.daily; pictures=$first.pictures; again=$again.pictures
  files=@(Get-ChildItem -LiteralPath $folder -Recurse -File | ForEach-Object { $_.FullName.Substring($folder.Length+1).Replace('\\','/') } | Sort-Object)
  status=ConvertTo-OdakBackupScript $folder (Get-OdakFolderPictures $folder) (Get-OdakLastBackup $folder) ([DateTime]'2026-12-16T09:00:00') ''
  config=[IO.File]::ReadAllText((Join-Path '${dir}' 'ODAK-Yedek.txt'))
  picked=$picked; requests=$requests.Count; fallback=Get-OdakDefaultFolder
} | ConvertTo-Json -Depth 3`,
      ],
      { encoding: "utf8" },
    );
    const result = JSON.parse(out);
    assert.equal(result.zips, 1);
    assert.equal(result.daily, "kayit-yedegi-2026-12-16.json");
    assert.equal(result.pictures, 1);
    assert.equal(result.again, 0);
    const files = result.files;
    assert.equal(files.filter((name) => name.endsWith(".json")).length, 14);
    assert.ok(files.includes("kayit-yedegi-2026-12-16.json"));
    assert.ok(!files.includes("kayit-yedegi-2026-11-01.json"));
    assert.ok(
      files.includes(`resimler/2026-12/2026-12-16 - Toplantı - ${ID}.png`),
    );
    assert.ok(!files.some((name) => /disari|baska/.test(name)));
    assert.equal(existsSync(join(dir, "disari.txt")), false);
    assert.equal(result.config, folder);
    // The first time, the folder is the one picked; "Değiştir" is a small
    // download the helper answers with the picker.
    assert.equal(result.picked, join(dir, "Benim Yedek"));
    assert.equal(result.requests, 1);
    // Closed without a choice, it is Documents\ODAK\Yedek.
    assert.match(result.fallback, /[\\/]ODAK[\\/]Yedek$/);
    const sandbox = { window: {} };
    vm.runInNewContext(result.status, sandbox);
    assert.deepEqual([...sandbox.window.ODAK_BACKUP.pictures], [ID]);
    assert.equal(sandbox.window.ODAK_BACKUP.last, "2026-12-16");
    assert.equal(sandbox.window.ODAK_BACKUP.folder, folder);
  },
);

test(
  "an older download never replaces the day's newer file, a picture that cannot be written does not stop the backup, and ODAK-Yedek.txt is read as UTF-8",
  { skip: !pwsh || !existsSync(pwsh) ? "PowerShell yok (PWSH)" : false },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "odak-yedek-2-"));
    writeFileSync(join(dir, BACKUP_MOVER_FILE), backupMoverSource());
    const older = await zipFiles(
      [{ name: "kayit-yedegi-2026-12-16.json", data: '{"eski":true}' }],
      { now: new Date(2026, 11, 16, 9, 0) },
    );
    const newer = await zipFiles(
      [
        { name: "kayit-yedegi-2026-12-16.json", data: '{"yeni":true}' },
        // Its month folder is taken by a file: the picture cannot be written.
        { name: `resimler/2026-12/2026-12-16 - Not - ${ID}.png`, data: "x" },
      ],
      { now: new Date(2026, 11, 16, 15, 0) },
    );
    writeFileSync(
      join(dir, "eski.zip"),
      Buffer.from(await older.arrayBuffer()),
    );
    writeFileSync(
      join(dir, "yeni.zip"),
      Buffer.from(await newer.arrayBuffer()),
    );
    const folder = join(dir, "Yedek");
    const out = execFileSync(
      pwsh,
      [
        "-NoProfile",
        "-Command",
        `. '${join(dir, BACKUP_MOVER_FILE)}'
[void][IO.Directory]::CreateDirectory('${folder}')
[IO.File]::WriteAllText('${join(folder, "resimler")}','engel')
$new=Import-OdakBackupZip '${join(dir, "yeni.zip")}' '${folder}'
$old=Import-OdakBackupZip '${join(dir, "eski.zip")}' '${folder}'
[ordered]@{
  skipped=$new.skipped; pictures=$new.pictures
  day=[IO.File]::ReadAllText('${join(folder, "kayit-yedegi-2026-12-16.json")}')
  utf8=(Read-OdakText '${join(dir, BACKUP_MOVER_FILE)}').Length -gt 0
} | ConvertTo-Json`,
      ],
      { encoding: "utf8" },
    );
    const result = JSON.parse(out);
    assert.equal(result.skipped, 1);
    assert.equal(result.pictures, 0);
    assert.equal(result.day, '{"yeni":true}');
    assert.equal(result.utf8, true);
  },
);

test(
  "several downloads at once are each moved, and a broken one is set aside after failing for 15 minutes",
  { skip: !pwsh || !existsSync(pwsh) ? "PowerShell yok (PWSH)" : false },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "odak-yedek-"));
    writeFileSync(join(dir, BACKUP_MOVER_FILE), backupMoverSource());
    const dl = join(dir, "dl");
    const folder = join(dir, "Yedek");
    mkdirSync(dl);
    mkdirSync(folder);
    for (const name of ["2026-12-17", "2026-12-18 (1)"]) {
      const day = name.slice(0, 10);
      const zip = await zipFiles([
        { name: `kayit-yedegi-${day}.json`, data: '{"version":1}' },
      ]);
      writeFileSync(
        join(dl, `odak-gunluk-yedek-${name}.zip`),
        Buffer.from(await zip.arrayBuffer()),
      );
    }
    writeFileSync(join(dl, "odak-gunluk-yedek-2026-12-19.zip"), "bozuk");
    const out = execFileSync(
      pwsh,
      [
        "-NoProfile",
        "-Command",
        `. '${join(dir, BACKUP_MOVER_FILE)}'
$failed=@{}
$now=[DateTime]::Now.AddMinutes(1)
$first=Invoke-OdakDownloads '${dl}' '${folder}' $failed $now
$second=Invoke-OdakDownloads '${dl}' '${folder}' $failed $now.AddMinutes(5)
$kept=@(Get-ChildItem -LiteralPath '${dl}' -File | ForEach-Object { $_.Name })
$third=Invoke-OdakDownloads '${dl}' '${folder}' $failed $now.AddMinutes(16)
$fourth=Invoke-OdakDownloads '${dl}' '${folder}' $failed $now.AddMinutes(17)
[ordered]@{
  changed=$first.changed; problem=$first.problem; quiet=$fourth.changed; kept=$kept
  downloads=@(Get-ChildItem -LiteralPath '${dl}' -File | ForEach-Object { $_.Name } | Sort-Object)
  folder=@(Get-ChildItem -LiteralPath '${folder}' -File | ForEach-Object { $_.Name } | Sort-Object)
  failed=$failed.Count
} | ConvertTo-Json -Depth 3`,
      ],
      { encoding: "utf8" },
    );
    const result = JSON.parse(out);
    assert.equal(result.changed, true);
    assert.match(result.problem, /^odak-gunluk-yedek-2026-12-19\.zip açılamadı: /);
    assert.deepEqual(result.folder, [
      "kayit-yedegi-2026-12-17.json",
      "kayit-yedegi-2026-12-18.json",
    ]);
    // Still tried after five minutes (a file held by OneDrive for a while);
    // set aside once it has failed for 15.
    assert.deepEqual(result.kept, ["odak-gunluk-yedek-2026-12-19.zip"]);
    assert.deepEqual(result.downloads, ["odak-gunluk-yedek-2026-12-19.zip.hatali"]);
    assert.equal(result.failed, 0);
    assert.equal(result.quiet, false);
  },
);

test(
  "the folder choice carries over to a new package folder, the last backup is today's at the latest and has its time",
  { skip: !pwsh || !existsSync(pwsh) ? "PowerShell yok (PWSH)" : false },
  () => {
    const dir = mkdtempSync(join(tmpdir(), "odak-yedek-"));
    writeFileSync(join(dir, BACKUP_MOVER_FILE), backupMoverSource());
    const user = join(dir, "AppData");
    const oldPackage = join(dir, "ODAK-1.24.10");
    const newPackage = join(dir, "ODAK-1.24.11");
    const quoted = join(dir, "Tırnaklı");
    const folder = join(dir, "Yedek Klasörü");
    for (const path of [user, oldPackage, newPackage, quoted, folder])
      mkdirSync(path);
    writeFileSync(join(quoted, "ODAK-Yedek.txt"), `"${folder}"\r\n`);
    for (const day of ["2026-12-18", "2026-12-19", "2027-01-05"])
      writeFileSync(join(folder, `kayit-yedegi-${day}.json`), "{}");
    const out = execFileSync(
      pwsh,
      [
        "-NoProfile",
        "-Command",
        `$env:LOCALAPPDATA='${user}'
. '${join(dir, BACKUP_MOVER_FILE)}'
$picked=Get-OdakBackupFolder '${oldPackage}' '' { param($start) '${folder}' }
$script:OdakChosenFolder=''
$asked=$false
$carried=Get-OdakBackupFolder '${newPackage}' '' { param($start) $script:asked=$true; 'baska' }
$script:OdakChosenFolder=''
$fromQuotes=Get-OdakBackupFolder '${quoted}' '' $null
$last=Get-OdakLastBackup '${folder}' '2026-12-19'
[IO.File]::SetLastWriteTime('${join(folder, "kayit-yedegi-2026-12-19.json")}',[DateTime]'2026-12-19T14:26:07')
[ordered]@{
  picked=$picked; carried=$carried; asked=$asked; fromQuotes=$fromQuotes
  kept=[IO.File]::ReadAllText('${join(newPackage, "ODAK-Yedek.txt")}')
  last=$last; any=Get-OdakLastBackup '${folder}'
  lastAt=Get-OdakLastBackupTime '${folder}' $last
  status=ConvertTo-OdakBackupScript '${folder}' @() $last ([DateTime]'2026-12-19T15:00:00') '' (Get-OdakLastBackupTime '${folder}' $last)
} | ConvertTo-Json -Depth 3`,
      ],
      { encoding: "utf8" },
    );
    const result = JSON.parse(out);
    assert.equal(result.picked, folder);
    // A new package folder takes the earlier choice without asking.
    assert.equal(result.carried, folder);
    assert.equal(result.asked, false);
    assert.equal(result.kept, folder);
    assert.equal(result.fromQuotes, folder);
    // A file dated in the future is not taken for today's.
    assert.equal(result.last, "2026-12-19");
    assert.equal(result.any, "2027-01-05");
    assert.equal(result.lastAt, "2026-12-19T14:26:07");
    const sandbox = { window: {} };
    vm.runInNewContext(result.status, sandbox);
    assert.equal(sandbox.window.ODAK_BACKUP.lastAt, "2026-12-19T14:26:07");
  },
);

test("only the newest started backup helper keeps running", () => {
  const source = backupMoverSource();
  assert.match(source, /'ODAK-Yedek\.aktif\.txt'/);
  assert.match(
    source,
    /if \(\$newest -and \$newest -ne \$PSScriptRoot\) \{ break \}/,
  );
});
