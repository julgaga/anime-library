@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title Shelf - mise a jour

echo.
echo  ============================================
echo    SHELF - reconstruction de l'application
echo  ============================================
echo.

REM --- 1. Node.js present ? ---------------------------------
where node >nul 2>nul
if errorlevel 1 goto ERR_NODE
for /f "delims=" %%V in ('node --version') do set "NODEV=%%V"
echo  [1/5] Node.js %NODEV% detecte.

REM --- 2. Configuration de build intacte ? ------------------
if not exist "package.json" goto ERR_PKG
findstr /C:"\"dist\"" package.json >nul 2>nul
if errorlevel 1 goto ERR_SCRIPT
if not exist "electron-builder.yml" goto ERR_YML
echo  [2/5] Configuration de build presente.

REM --- 3. Dependances installees ? --------------------------
if exist "node_modules\electron\dist\electron.exe" goto DEPS_OK
echo  [3/5] Dependances absentes ou incompletes, installation...
call npm install
if errorlevel 1 goto ERR_INSTALL
goto DEPS_DONE
:DEPS_OK
echo  [3/5] Dependances deja installees.
:DEPS_DONE

REM --- 4. Numero de version ---------------------------------
for /f "delims=" %%V in ('node -p "require('./package.json').version"') do set "APPV=%%V"
echo.
echo  Version actuelle : %APPV%
set "BUMP="
set /p BUMP=  Incrementer la version avant de construire ? [o/N] 
if /i "%BUMP%"=="o" (
  call npm version patch --no-git-tag-version >nul
  if errorlevel 1 goto ERR_VERSION
  for /f "delims=" %%V in ('node -p "require('./package.json').version"') do set "APPV=%%V"
  echo  Nouvelle version : %APPV%
)
echo  [4/5] Version retenue : %APPV%

REM --- 5. Construction --------------------------------------
echo.
echo  [5/5] Construction de l'installateur, patiente...
echo.
call npm run dist
if errorlevel 1 goto ERR_BUILD

REM --- Resultat ---------------------------------------------
set "LATEST="
for /f "delims=" %%F in ('dir /b /o-d "dist\Shelf Setup *.exe" 2^>nul') do (
  if not defined LATEST set "LATEST=%%F"
)
if not defined LATEST goto ERR_NOEXE

echo.
echo  ============================================
echo    TERMINE
echo  ============================================
echo.
echo    Installateur : dist\%LATEST%
echo.
echo    C'est ce fichier qu'il faut envoyer a tes potes.
echo    Ils devront cliquer sur "Informations complementaires"
echo    puis "Executer quand meme" a l'ouverture.
echo.

set "OLDCOUNT=0"
for /f %%N in ('dir /b "dist\Shelf Setup *.exe" 2^>nul ^| find /c /v ""') do set "OLDCOUNT=%%N"
if %OLDCOUNT% GTR 1 (
  echo    Attention : %OLDCOUNT% installateurs dans dist\, pense
  echo    a supprimer les anciens pour ne pas te tromper.
  echo.
)

set "RUN="
set /p RUN=  Installer cette version sur ce PC maintenant ? [o/N] 
if /i "%RUN%"=="o" start "" "dist\%LATEST%"

set "OPEN="
set /p OPEN=  Ouvrir le dossier dist ? [o/N] 
if /i "%OPEN%"=="o" explorer "dist"

goto END

REM --- Erreurs ----------------------------------------------
:ERR_NODE
echo.
echo  ERREUR : Node.js est introuvable.
echo  Installe la version LTS depuis https://nodejs.org
echo  puis rouvre une fenetre et relance ce script.
goto END

:ERR_PKG
echo.
echo  ERREUR : package.json introuvable.
echo  Ce script doit rester dans le dossier du projet.
goto END

:ERR_SCRIPT
echo.
echo  ERREUR : le script "dist" a disparu de package.json.
echo  Il doit contenir :
echo      "scripts": { "start": "electron .", "dist": "electron-builder" }
echo      "devDependencies": { "electron": "^31.0.0", "electron-builder": "^24.13.3" }
goto END

:ERR_YML
echo.
echo  ERREUR : electron-builder.yml est introuvable.
echo  C'est lui qui contient la configuration de packaging.
goto END

:ERR_INSTALL
echo.
echo  ERREUR : npm install a echoue. Verifie ta connexion internet.
goto END

:ERR_VERSION
echo.
echo  ERREUR : impossible d'incrementer la version.
goto END

:ERR_BUILD
echo.
echo  ERREUR : la construction a echoue.
echo  Si tu vois "audited 1 package", node_modules a ete vide :
echo  verifie package.json puis relance ce script.
goto END

:ERR_NOEXE
echo.
echo  ERREUR : aucun installateur trouve dans dist\ apres la construction.
goto END

:END
echo.
pause
endlocal
