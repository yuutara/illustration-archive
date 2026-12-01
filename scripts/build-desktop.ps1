#requires -Version 7.0
# Builds the Windows desktop app as a self-contained app image (no auto-update yet; build-installer.ps1 packs it).
# Output: dist\IllustrationArchive\IllustrationArchive.exe plus a zip of that folder.
# Tests are not run here; run them separately (see docs/DESKTOP_POC.md).
param(
    # A JDK 21+ that contains jlink and jpackage, with its jmods.
    [string]$JavaHome = $env:JAVA_HOME,
    # Extra Maven arguments, e.g. '-Dmaven.repo.local=C:\Users\me\.m2\repository'.
    [string[]]$MavenArgs = @(),
    # Another folder lets you build while the app in dist is running.
    [string]$OutputDir = (Join-Path (Split-Path -Parent $PSScriptRoot) 'dist'),
    # Goes into the EXE and the image. build-installer.ps1 must be given the same one; the release number is the
    # user's decision, so it is not derived from Maven's version.
    [string]$AppVersion = '0.0.1'
)
$ErrorActionPreference = 'Stop'

# Windows keeps version numbers as four 16-bit parts.
if ($AppVersion -notmatch '^\d{1,5}(\.\d{1,5}){1,3}$' -or ($AppVersion -split '\.' | Where-Object { [int]$_ -gt 65535 })) {
    throw "AppVersion '$AppVersion' is not two to four numbers from 0 to 65535, such as 0.6.0."
}

$root = Split-Path -Parent $PSScriptRoot
# Canonical names for existing ancestors, including junctions and short names.
if (-not ('IAImagePath' -as [type])) {
    Add-Type -TypeDefinition @"
using System;
using System.IO;
using System.ComponentModel;
using System.Text;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class IAImagePath {
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern SafeFileHandle CreateFile(string path, uint access, FileShare share, IntPtr security,
        uint creation, uint flags, IntPtr template);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern uint GetFinalPathNameByHandle(SafeFileHandle h, StringBuilder name, uint size, uint flags);
    public static string Resolve(string path) {
        using (var h = CreateFile(path, 0, FileShare.ReadWrite | FileShare.Delete, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero)) {
            if (h.IsInvalid) {
                int error = Marshal.GetLastWin32Error();
                if (error != 2 && error != 3) throw new Win32Exception(error);
                string parent = Path.GetDirectoryName(path);
                if (parent == null) throw new DirectoryNotFoundException(path);
                return Path.Combine(Resolve(parent), Path.GetFileName(path));
            }
            var name = new StringBuilder(32768);
            uint length = GetFinalPathNameByHandle(h, name, (uint)name.Capacity, 0);
            if (length == 0 || length >= name.Capacity) throw new Win32Exception(Marshal.GetLastWin32Error());
            return name.ToString();
        }
    }
}
"@
}

function Assert-ImageTarget([string]$Image) {
    $actual = [IAImagePath]::Resolve($Image).TrimEnd('\') + '\'
    $parent = [IAImagePath]::Resolve((Split-Path -Parent $Image)).TrimEnd('\')
    if ($actual -ne "$parent\IllustrationArchive\") { throw 'Build image is a redirected target.' }
    $imagePath = $Image.TrimEnd('\') + '\'
    foreach ($library in @((Join-Path $env:LOCALAPPDATA 'IllustrationArchive'),
                           (Join-Path $env:LOCALAPPDATA 'IllustrationArchivePoC'),
                           $env:ILLUSTRATION_ARCHIVE_DESKTOP_HOME)) {
        if (!$library) { continue }
        $libraryPath = [IO.Path]::GetFullPath($library).TrimEnd('\') + '\'
        if ($imagePath.StartsWith($libraryPath, [StringComparison]::OrdinalIgnoreCase) -or
            $libraryPath.StartsWith($imagePath, [StringComparison]::OrdinalIgnoreCase)) {
            throw 'Build image overlaps a library directory.'
        }
        $data = [IAImagePath]::Resolve([IO.Path]::GetFullPath($library)).TrimEnd('\') + '\'
        if ($actual.StartsWith($data, [StringComparison]::OrdinalIgnoreCase) -or
            $data.StartsWith($actual, [StringComparison]::OrdinalIgnoreCase)) {
            throw 'Build image overlaps a library directory.'
        }
    }
    if (Test-Path -LiteralPath $Image) {
        foreach ($marker in 'data\archive.mv.db', 'media', 'config\settings.properties', 'instance.lock') {
            if (Test-Path -LiteralPath (Join-Path $Image $marker)) { throw 'Build image contains library data.' }
        }
        foreach ($marker in 'IllustrationArchive.exe', 'app\.jpackage.xml') {
            if (!(Test-Path -LiteralPath (Join-Path $Image $marker) -PathType Leaf)) { throw 'Not a jpackage image.' }
        }
        if (Get-ChildItem -LiteralPath $Image -Recurse -Force -Attributes ReparsePoint | Select-Object -First 1) {
            throw 'Build image contains a redirected file or directory.'
        }
    }
}

$OutputDir = [IO.Path]::GetFullPath($OutputDir, (Get-Location).Path)
$image = Join-Path $OutputDir 'IllustrationArchive'
Assert-ImageTarget $image
$java = Join-Path $JavaHome 'bin\java.exe'
$jlink = Join-Path $JavaHome 'bin\jlink.exe'
$jpackage = Join-Path $JavaHome 'bin\jpackage.exe'
if (-not (Test-Path $jpackage) -or -not (Test-Path $jlink)) {
    throw "jlink / jpackage not found under '$JavaHome'. Pass -JavaHome with a JDK 21+ directory."
}

# The runtime holds what the app and its libraries use, not the JDK's development tools.
$modules = @(
    'java.base', 'java.compiler', 'java.datatransfer', 'java.desktop', 'java.instrument', 'java.logging',
    'java.management', 'java.management.rmi', 'java.naming', 'java.net.http', 'java.prefs', 'java.rmi',
    'java.scripting', 'java.security.jgss', 'java.security.sasl', 'java.sql', 'java.sql.rowset',
    'java.transaction.xa', 'java.xml', 'java.xml.crypto', 'jdk.charsets', 'jdk.crypto.ec', 'jdk.crypto.mscapi',
    'jdk.httpserver', 'jdk.localedata', 'jdk.management', 'jdk.naming.dns', 'jdk.net', 'jdk.security.auth',
    'jdk.security.jgss', 'jdk.unsupported', 'jdk.zipfs'
) -join ','

Push-Location $root
try {
    # A running app locks files in the image; deleting around them would leave a half-removed app.
    $imagePrefix = Join-Path $OutputDir 'IllustrationArchive\'
    $running = Get-Process -Name IllustrationArchive -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -and $_.Path.StartsWith($imagePrefix, [StringComparison]::OrdinalIgnoreCase) }
    if ($running) {
        throw "The app is running from $OutputDir (PID $($running.Id -join ', ')). Close its window, then rebuild."
    }

    $env:JAVA_HOME = $JavaHome
    # Not 'mvn clean': a locally running instance may hold files under target\. Removing compiled classes
    # and old jars is enough to keep stale classes out of the package.
    Remove-Item target\classes -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item target\*.jar, target\*.jar.original -Force -ErrorAction SilentlyContinue
    & .\mvnw.cmd @MavenArgs '-DskipTests' package
    if ($LASTEXITCODE -ne 0) { throw 'Maven package failed.' }

    $jar = Get-ChildItem target\*.jar | Where-Object Name -notlike '*-plain.jar' | Select-Object -First 1

    # Unpacked libraries start about a quarter faster than jars nested in the Boot jar, and class data
    # sharing only works with them.
    $inputDir = Join-Path $root 'target\desktop-input'
    Remove-Item $inputDir -Recurse -Force -ErrorAction SilentlyContinue
    & $java -Djarmode=tools -jar $jar.FullName extract --destination $inputDir
    if ($LASTEXITCODE -ne 0) { throw 'Extracting the application failed.' }
    # The java launcher picks the @125pct and similar files next to the named image by display scale.
    Copy-Item packaging\icon\splash*.png $inputDir

    # jpackage's own runtime has no base CDS archive. That one works wherever the app is installed.
    $runtime = Join-Path $root 'target\desktop-runtime'
    Remove-Item $runtime -Recurse -Force -ErrorAction SilentlyContinue
    & $jlink --add-modules $modules --generate-cds-archive --no-man-pages --no-header-files --output $runtime
    if ($LASTEXITCODE -ne 0) { throw 'jlink failed.' }

    $dist = $OutputDir
    Assert-ImageTarget $image
    if (Test-Path -LiteralPath $image) { Remove-Item -LiteralPath $image -Recurse -Force }
    New-Item -ItemType Directory $dist -Force | Out-Null

    # The flag switches main() to the desktop launcher. There is no application class data archive: JDK 21 checks
    # one against the absolute jar paths it was trained with, so an archive made here only works on this machine.
    & $jpackage --type app-image `
        --name IllustrationArchive `
        --app-version $AppVersion `
        --vendor yuutara `
        --description 'Illustration Archive' `
        --icon packaging\icon\app.ico `
        --runtime-image $runtime `
        --input $inputDir `
        --main-jar $jar.Name `
        --java-options '-splash:$APPDIR/splash.png' `
        --java-options '-Dillustration-archive.desktop=true' `
        --java-options '-Dfile.encoding=UTF-8' `
        --dest $dist
    if ($LASTEXITCODE -ne 0) { throw 'jpackage failed.' }

    # One fixed time for every jar, so two builds compare file by file. Even seconds, because a zip keeps no finer.
    $appDir = Join-Path $image 'app'
    $stamp = [datetime]::new(2026, 1, 1, 0, 0, 0, [DateTimeKind]::Utc)
    Get-ChildItem $appDir -Recurse -Filter *.jar | ForEach-Object { $_.LastWriteTimeUtc = $stamp }

    & (Join-Path $PSScriptRoot 'check-desktop-package.ps1') -Image $image

    $zip = Join-Path $dist 'IllustrationArchive-win64.zip'
    Remove-Item $zip -Force -ErrorAction SilentlyContinue
    Compress-Archive -Path $image -DestinationPath $zip
    $size = (Get-ChildItem $image -Recurse -File | Measure-Object Length -Sum).Sum / 1MB
    Write-Host ("App image: {0} ({1:N0} MB)" -f $image, $size)
    Write-Host "Zip:       $zip"
}
finally {
    Pop-Location
}
