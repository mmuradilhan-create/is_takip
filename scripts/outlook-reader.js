/**
 * ODAK-Outlook.ps1: reads the calendar of the classic Outlook that is already
 * open on this PC and writes the next days' meetings beside TAKIP.html as
 * ODAK-Outlook.js, which the page loads as a plain script. It only reads; it
 * never starts Outlook and never writes to it. The window helper starts it,
 * and it stops on its own once the helper (and so every ODAK window) is gone.
 */
import { OUTLOOK_FEED_FILE } from "../src/outlook-meetings.js";

export { OUTLOOK_FEED_FILE };
export const OUTLOOK_READER_FILE = "ODAK-Outlook.ps1";

export function outlookReaderSource() {
  return `$ErrorActionPreference='Stop'
$invariant=[Globalization.CultureInfo]::InvariantCulture

# One Outlook appointment as ODAK reads it, or nothing for what is not a
# meeting to show: all-day entries, cancelled ones and declined invitations.
function ConvertTo-OdakMeeting($item,[DateTime]$from,[DateTime]$until) {
  if ([int]$item.Class -ne 26) { return $null }
  if ($item.AllDayEvent) { return $null }
  $state=[int]$item.MeetingStatus
  if ($state -eq 5 -or $state -eq 7) { return $null }
  if ([int]$item.ResponseStatus -eq 4) { return $null }
  $start=[DateTime]$item.Start
  $end=[DateTime]$item.End
  if ($start -ge $until -or $end -le $from) { return $null }
  $title=([string]$item.Subject).Trim()
  if (!$title) { $title='(Konusuz)' }
  $key=''
  try { $key=[string]$item.GlobalAppointmentID } catch {}
  if (!$key) { try { $key=[string]$item.EntryID } catch {} }
  $place=''
  try { $place=([string]$item.Location).Trim() } catch {}
  return [ordered]@{
    id=($key+'|'+$start.ToString('yyyy-MM-ddTHH:mm',$invariant))
    title=$title
    start=$start.ToString('yyyy-MM-ddTHH:mm',$invariant)
    end=$end.ToString('yyyy-MM-ddTHH:mm',$invariant)
    location=$place
  }
}

# The calendar from today for the given days; recurring meetings come as
# their single occurrences.
function Read-OdakCalendar($app,[DateTime]$from,[int]$days) {
  $until=$from.AddDays($days)
  $items=$app.GetNamespace('MAPI').GetDefaultFolder(9).Items
  $items.IncludeRecurrences=$true
  $items.Sort('[Start]')
  $found=$items.Restrict("[Start] < '"+$until.ToString('g')+"' AND [End] > '"+$from.ToString('g')+"'")
  $list=New-Object System.Collections.ArrayList
  $item=$found.GetFirst()
  $guard=0
  while ($null -ne $item -and $guard -lt 400) {
    $guard++
    try { $entry=ConvertTo-OdakMeeting $item $from $until; if ($entry) { [void]$list.Add($entry) } } catch {}
    $item=$found.GetNext()
  }
  return ,$list.ToArray()
}

function Get-OdakOutlookFeed($app,[DateTime]$now) {
  $feed=[ordered]@{ readAt=$now.ToString('yyyy-MM-ddTHH:mm:ss',$invariant); state='closed'; items=@() }
  if ($null -eq $app) { return $feed }
  try {
    $feed.items=Read-OdakCalendar $app $now.Date 7
    $feed.state='ok'
  } catch {
    $feed.state='error'
    $feed.message=[string]$_.Exception.Message
  }
  return $feed
}

function ConvertTo-OdakFeedScript($feed) {
  return 'window.ODAK_OUTLOOK='+(ConvertTo-Json $feed -Depth 4 -Compress)+';'
}

# Only an Outlook that is already running is read; none is started.
function Get-OdakOutlookApp {
  try { return [Runtime.InteropServices.Marshal]::GetActiveObject('Outlook.Application') } catch { return $null }
}

function Write-OdakFeed([string]$target,[string]$text) {
  $temp=$target+'.tmp'
  [IO.File]::WriteAllText($temp,$text,(New-Object System.Text.UTF8Encoding $false))
  if (Test-Path -LiteralPath $target -PathType Leaf) { [IO.File]::Replace($temp,$target,[NullString]::Value) }
  else { [IO.File]::Move($temp,$target) }
}

function Test-OdakHelper([string]$prefix) {
  try { $ready=[Threading.EventWaitHandle]::OpenExisting($prefix+'.Ready') } catch { return $false }
  try { return $ready.WaitOne(0) } finally { $ready.Dispose() }
}

if ($MyInvocation.InvocationName -ne '.') {
  $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $prefix='Local\\ODAK.WindowSizing.'+$sid
  $target=Join-Path $PSScriptRoot '${OUTLOOK_FEED_FILE}'
  $single=New-Object System.Threading.Mutex($false,($prefix+'.Outlook'))
  $owned=$false
  try { $owned=$single.WaitOne(0) } catch [Threading.AbandonedMutexException] { $owned=$true }
  if (!$owned) { $single.Dispose(); return }
  try {
    $running=$true
    while ($running) {
      $app=Get-OdakOutlookApp
      try { $feed=Get-OdakOutlookFeed $app ([DateTime]::Now) }
      finally { if ($null -ne $app) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($app) } }
      try { Write-OdakFeed $target (ConvertTo-OdakFeedScript $feed) } catch {}
      for ($i=0; $i -lt 12; $i++) {
        Start-Sleep -Seconds 5
        if (!(Test-OdakHelper $prefix)) { $running=$false; break }
      }
    }
  } finally {
    $single.ReleaseMutex()
    $single.Dispose()
  }
}
`;
}
