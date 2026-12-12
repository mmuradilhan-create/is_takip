import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import {
  OUTLOOK_FEED_FILE,
  outlookReaderSource,
} from "../scripts/outlook-reader.js";
import {
  createWindowsLauncher,
  windowHelperSource,
} from "../scripts/window-launcher.js";

const source = outlookReaderSource();

test("the Outlook reader only reads an Outlook that is already open", () => {
  // Outlook is asked for only once this user's OUTLOOK.EXE is seen running,
  // and created only while it has its window (not while closing).
  assert.match(source, /Where-Object \{ \$_\.SessionId -eq \$session \}/);
  const attach = source.slice(source.indexOf("function Get-OdakOutlookApp"));
  const running = attach.indexOf("Get-OdakOwnProcess 'OUTLOOK'");
  assert.ok(running > 0);
  assert.ok(attach.indexOf("GetActiveObject('Outlook.Application')") > running);
  const window = attach.indexOf("MainWindowHandle -ne [IntPtr]::Zero");
  assert.ok(window > running);
  assert.ok(
    attach.indexOf("New-Object -ComObject 'Outlook.Application'") > window,
  );
  assert.equal(source.match(/-ComObject/g).length, 1);
  // Nothing is written back to Outlook.
  assert.doesNotMatch(source, /\.(Save|Delete|Send|Move|Display)\(/);
  assert.match(source, /Join-Path \$PSScriptRoot 'ODAK-Outlook\.js'/);
  assert.equal(OUTLOOK_FEED_FILE, "ODAK-Outlook.js");
  // It stops with the window helper and runs once per user.
  assert.match(source, /OpenExisting\(\$prefix\+'\.Ready'\)/);
  assert.match(source, /\$prefix\+'\.Outlook\.'\+\$folderKey/);
  // The calendar file goes once ODAK closes.
  assert.match(source, /\[IO\.File\]::Delete\(\$target\)/);
});

test("the window helper starts the Outlook reader beside it once it is ready", () => {
  const helper = windowHelperSource();
  const ready = helper.indexOf("$ready.Set()");
  const start = helper.indexOf("ODAK-Outlook.ps1");
  assert.ok(ready > 0 && start > ready);
  assert.match(helper, /Test-Path -LiteralPath \$outlook -PathType Leaf/);
  assert.match(helper, /-WindowStyle Hidden/);
});

test("both launchers also start the Outlook reader once the window helper is ready", () => {
  for (const mode of ["desktop", "widget"]) {
    const launcher = createWindowsLauncher(mode);
    const start = launcher.indexOf("'ODAK-Outlook.ps1'");
    assert.ok(start > launcher.indexOf("$sizingReady=$ready.WaitOne(10000)"));
    assert.match(
      launcher.slice(start - 120, start),
      /if \(\$sizingReady\) \{ \$outlook=Join-Path/,
    );
  }
});

// The reader runs against a stand-in Outlook when PowerShell is at hand
// (set PWSH to its path); Windows PowerShell 5.1 runs the same script.
const pwsh = process.env.PWSH;
test(
  "the Outlook reader turns a calendar into the meetings ODAK shows",
  { skip: !pwsh || !existsSync(pwsh) ? "PowerShell yok (PWSH)" : false },
  () => {
    const folder = mkdtempSync(join(tmpdir(), "odak-outlook-"));
    const script = join(folder, "ODAK-Outlook.ps1");
    writeFileSync(script, source);
    const probe = join(folder, "probe.ps1");
    writeFileSync(
      probe,
      `. '${script}'
function Appointment($subject,$start,$end,$extra) {
  $item=[ordered]@{ Class=26; AllDayEvent=$false; MeetingStatus=1; ResponseStatus=3; Subject=$subject; Start=[DateTime]$start; End=[DateTime]$end; GlobalAppointmentID='G-'+$subject; Location='' }
  if ($extra) { foreach ($k in $extra.Keys) { $item[$k]=$extra[$k] } }
  return [pscustomobject]$item
}
$list=@(
  (Appointment 'Haftalık durum' '2026-12-07T10:00' '2026-12-07T11:00' @{ Location=' Oda 3 '; IsRecurring=$true }),
  (Appointment 'Haftalık durum' '2026-12-14T10:00' '2026-12-14T11:00' @{ IsRecurring=$true }),
  (Appointment 'Doktor' '2026-12-08T08:00' '2026-12-08T09:00' @{ Location='Hastane'; Sensitivity=2 }),
  (Appointment 'İptal edilen' '2026-12-07T12:00' '2026-12-07T13:00' @{ MeetingStatus=5 }),
  (Appointment 'Reddedilen' '2026-12-07T14:00' '2026-12-07T15:00' @{ ResponseStatus=4 }),
  (Appointment 'Bayram' '2026-12-08T00:00' '2026-12-09T00:00' @{ AllDayEvent=$true }),
  (Appointment 'Not' '2026-12-07T09:00' '2026-12-07T09:30' @{ Class=43 }),
  (Appointment '   ' '2026-12-09T16:00' '2026-12-09T16:30' @{ GlobalAppointmentID=''; EntryID='E-9' }),
  (Appointment 'Bozuk' '2026-12-10T08:00' '2026-12-10T09:00' @{ Start='olmaz' }),
  (Appointment 'Geçen hafta' '2026-11-30T09:00' '2026-11-30T10:00' $null),
  (Appointment 'Çok eski' '2026-11-20T09:00' '2026-11-20T10:00' $null),
  (Appointment 'Çok ileri' '2027-01-20T09:00' '2027-01-20T10:00' $null)
)
$found=[pscustomobject]@{ list=$list; at=0 }
$found | Add-Member ScriptMethod GetFirst { $this.at=0; return $this.list[0] }
$found | Add-Member ScriptMethod GetNext { $this.at++; if ($this.at -lt $this.list.Count) { return $this.list[$this.at] }; return $null }
$items=[pscustomobject]@{ IncludeRecurrences=$false; sorted=''; filter=''; found=$found }
$items | Add-Member ScriptMethod Sort { param($key) $this.sorted=$key }
$items | Add-Member ScriptMethod Restrict { param($filter) $this.filter=$filter; return $this.found }
$calendar=[pscustomobject]@{ Items=$items }
$space=[pscustomobject]@{ calendar=$calendar }
$space | Add-Member ScriptMethod GetDefaultFolder { param($kind) if ($kind -ne 9) { throw 'takvim değil' }; return $this.calendar }
$app=[pscustomobject]@{ space=$space }
$app | Add-Member ScriptMethod GetNamespace { param($name) return $this.space }
$feed=Get-OdakOutlookFeed $app ([DateTime]'2026-12-07T09:30:00')
$broken=[pscustomobject]@{}
$broken | Add-Member ScriptMethod GetNamespace { param($name) throw 'Outlook meşgul' }
$out=Join-Path '${folder}' '${OUTLOOK_FEED_FILE}'
Write-OdakFeed $out (ConvertTo-OdakFeedScript $feed)
Write-OdakFeed $out (ConvertTo-OdakFeedScript $feed)
# Which programs run, and what asking Windows for Outlook gives.
$script:running=@()
$script:session=[Diagnostics.Process]::GetCurrentProcess().SessionId
$script:window=[IntPtr]1
function Get-Process { param([string]$Name,$ErrorAction) if ($script:running -contains $Name) { return [pscustomobject]@{ Name=$Name; SessionId=$script:session; MainWindowHandle=$script:window } } }
function New-Object { if ($args[0] -eq '-ComObject') { if ($script:attach -is [string]) { throw $script:attach }; return $script:attach }; Microsoft.PowerShell.Utility\\New-Object @args }
$at=[DateTime]'2026-12-07T09:30:00'
$none=Read-OdakOutlook $at
$script:running=@('olk')
$newOnly=Read-OdakOutlook $at
$script:running=@('OUTLOOK','olk'); $script:attach=$app
$classic=Read-OdakOutlook $at
$script:attach='Sunucu yürütme başarısız'
$refused=Read-OdakOutlook $at
# Another user's Outlook on the same PC, or one closing (no window): never
# asked for, so never started.
$script:attach='Outlook başlatıldı'
$script:running=@('OUTLOOK'); $script:session=$script:session+1
$otherUser=Read-OdakOutlook $at
$script:session=[Diagnostics.Process]::GetCurrentProcess().SessionId; $script:window=[IntPtr]::Zero
$closing=Read-OdakOutlook $at
[ordered]@{
  none=(ConvertTo-OdakFeedScript $none); newOnly=(ConvertTo-OdakFeedScript $newOnly)
  classic=(ConvertTo-OdakFeedScript $classic); refused=(ConvertTo-OdakFeedScript $refused)
  otherUser=(ConvertTo-OdakFeedScript $otherUser); closing=(ConvertTo-OdakFeedScript $closing)
  recurrences=$items.IncludeRecurrences; sorted=$items.sorted; filter=$items.filter
  closed=(ConvertTo-OdakFeedScript (Get-OdakOutlookFeed $null ([DateTime]'2026-12-07T09:30:00')))
  broken=(ConvertTo-OdakFeedScript (Get-OdakOutlookFeed $broken ([DateTime]'2026-12-07T09:30:00')))
} | ConvertTo-Json -Compress`,
    );
    const raw = execFileSync(
      pwsh,
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-File", probe],
      { encoding: "utf8" },
    );
    const result = JSON.parse(raw.trim().split("\n").pop());
    assert.equal(result.recurrences, true);
    assert.equal(result.sorted, "[Start]");
    assert.match(result.filter, /^\[Start\] < '.+' AND \[End\] > '.+'$/);
    const read = (text) => {
      const context = { window: {} };
      vm.runInNewContext(text, context);
      return context.window.ODAK_OUTLOOK;
    };
    const written = read(readFileSync(join(folder, OUTLOOK_FEED_FILE), "utf8"));
    assert.equal(written.state, "ok");
    assert.equal(written.readAt, "2026-12-07T09:30:00");
    assert.deepEqual(JSON.parse(JSON.stringify(written.items)), [
      // One occurrence of a series is told apart by its day; a single
      // meeting keeps its id however it is moved.
      {
        id: "G-Haftalık durum|2026-12-07",
        title: "Haftalık durum",
        start: "2026-12-07T10:00",
        end: "2026-12-07T11:00",
        location: "Oda 3",
      },
      {
        id: "G-Haftalık durum|2026-12-14",
        title: "Haftalık durum",
        start: "2026-12-14T10:00",
        end: "2026-12-14T11:00",
        location: "",
      },
      // A private appointment shows only that it is there.
      {
        id: "G-Doktor",
        title: "(Özel)",
        start: "2026-12-08T08:00",
        end: "2026-12-08T09:00",
        location: "",
      },
      {
        id: "E-9",
        title: "(Konusuz)",
        start: "2026-12-09T16:00",
        end: "2026-12-09T16:30",
        location: "",
      },
      // A week back is read too; earlier and later ones are not.
      {
        id: "G-Geçen hafta",
        title: "Geçen hafta",
        start: "2026-11-30T09:00",
        end: "2026-11-30T10:00",
        location: "",
      },
    ]);
    assert.equal(read(result.closed).state, "closed");
    assert.deepEqual([...read(result.closed).items], []);
    const broken = read(result.broken);
    assert.equal(broken.state, "error");
    assert.match(broken.message, /Outlook meşgul/);
    assert.ok(!existsSync(`${join(folder, OUTLOOK_FEED_FILE)}.tmp`));
    // Nothing running: closed; only the new Outlook: said so; the classic
    // one is read even when Windows does not list it as running; a refusal
    // is reported with its reason.
    assert.equal(read(result.none).state, "closed");
    assert.equal(read(result.newOnly).state, "new");
    const classic = read(result.classic);
    assert.equal(classic.state, "ok", classic.message);
    assert.equal(classic.items.length, 5);
    assert.equal(read(result.otherUser).state, "closed");
    assert.equal(read(result.closing).state, "closed");
    const refused = read(result.refused);
    assert.equal(refused.state, "error");
    assert.match(refused.message, /Sunucu yürütme başarısız/);
  },
);
