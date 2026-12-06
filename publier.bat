@echo off
chcp 65001 >nul
setlocal EnableDelayedExpansion
cd /d "%~dp0"
title Shelf - publier une version

echo.
echo  ============================================
echo    SHELF - publier une nouvelle version
echo  ============================================
echo.
echo  Ce script construit Shelf puis cree une release GitHub.
echo  Les Shelf installes chez toi et chez tes potes la verront
echo  avec le bouton "Rechercher une mise a jour".
echo.

REM --- 1. Outils ---------------------------------------------
where node >nul 2>nul || (echo  ERREUR : Node.js introuvable. & goto FIN)
where gh >nul 2>nul || (echo  ERREUR : GitHub CLI ^(gh^) introuvable. & goto FIN)
gh auth status >nul 2>nul || (echo  ERREUR : gh n'est pas connecte. Lance : gh auth login & goto FIN)
echo  [1/6] Node, gh et la connexion GitHub sont OK.

REM --- 2. Rien d'oublie ? -------------------------------------
REM Une release doit correspondre a du code enregistre (commite).
for /f %%N in ('git status --porcelain ^| find /c /v ""') do set "SALE=%%N"
if not "%SALE%"=="0" (
  echo.
  echo  Il y a %SALE% fichier^(s^) modifie^(s^) pas encore enregistre^(s^) dans git :
  git status --short
  echo.
  set "OK="
  set /p OK=  Les enregistrer dans cette version ? [o/N]
  if /i not "!OK!"=="o" (echo  Annule. & goto FIN)
)
echo  [2/6] Code pret.

REM --- 3. Numero de version -----------------------------------
for /f "delims=" %%V in ('node -p "require('./package.json').version"') do set "AVANT=%%V"
echo.
echo  Version actuelle : %AVANT%
echo    1 = correction   ^(%AVANT% -^> petit numero +1^)
echo    2 = nouveautes   ^(numero du milieu +1^)
echo    3 = grosse refonte ^(premier numero +1^)
set "TYPE="
set /p TYPE=  Ton choix [1/2/3] :
if "%TYPE%"=="1" (set "NIVEAU=patch") else if "%TYPE%"=="2" (set "NIVEAU=minor") else if "%TYPE%"=="3" (set "NIVEAU=major") else (echo  Choix invalide. & goto FIN)
call npm version %NIVEAU% --no-git-tag-version >nul || (echo  ERREUR : version non modifiee. & goto FIN)
for /f "delims=" %%V in ('node -p "require('./package.json').version"') do set "V=%%V"
echo  [3/6] Nouvelle version : %V%

echo.
echo  Ce qui change dans cette version, en une ligne
set "NOTES="
set /p NOTES=  ^(ce que tes potes liront^) :
if "%NOTES%"=="" set "NOTES=Ameliorations et corrections."

REM --- 4. Construction ----------------------------------------
echo.
echo  [4/6] Construction, patiente...
call npx electron-builder --publish never
if errorlevel 1 (echo  ERREUR : la construction a echoue. & goto RESTAURER)

REM Les trois fichiers sans lesquels la mise a jour auto ne marche pas.
for %%F in ("dist\Shelf-Setup-%V%.exe" "dist\Shelf-Setup-%V%.exe.blockmap" "dist\latest.yml" "dist\Shelf-%V%-portable.exe") do (
  if not exist %%F (echo  ERREUR : %%~F manquant. & goto RESTAURER)
)
findstr /c:"version: %V%" dist\latest.yml >nul || (echo  ERREUR : latest.yml n'annonce pas la %V%. & goto RESTAURER)
echo  [4/6] Fichiers prets :
echo        dist\Shelf-Setup-%V%.exe
echo        dist\Shelf-Setup-%V%.exe.blockmap
echo        dist\latest.yml
echo        dist\Shelf-%V%-portable.exe

REM --- 5. Confirmation ----------------------------------------
echo.
echo  Le depot est PUBLIC : la release sera visible par tout le monde,
echo  et tous les Shelf installes vont la proposer.
set "GO="
set /p GO=  Publier Shelf %V% sur GitHub maintenant ? [o/N]
if /i not "%GO%"=="o" (
  echo.
  echo  Rien n'a ete publie. Les fichiers restent dans dist\.
  echo  La version reste a %V% dans package.json : relance ce script
  echo  et choisis le meme type pour reessayer, ou remets %AVANT% a la main.
  goto FIN
)

REM --- 6. Git puis release ------------------------------------
git add -A
git commit -m "Version %V%" -m "%NOTES%" >nul
git tag v%V%
git push origin HEAD --tags || (echo  ERREUR : envoi git refuse. & goto FIN)
gh release create v%V% --title "Shelf %V%" --notes "%NOTES%" "dist\Shelf-Setup-%V%.exe" "dist\Shelf-Setup-%V%.exe.blockmap" "dist\latest.yml" "dist\Shelf-%V%-portable.exe"
if errorlevel 1 (echo  ERREUR : la release n'a pas pu etre creee. & goto FIN)

echo.
echo  ============================================
echo    PUBLIE : Shelf %V%
echo  ============================================
echo   https://github.com/julgaga/anime-library/releases/tag/v%V%
echo.
echo   A tes potes : le lien ci-dessus, fichier Shelf-Setup-%V%.exe
echo   ^(installe une fois, il se met ensuite a jour depuis Shelf^).
goto FIN

:RESTAURER
call npm version %AVANT% --no-git-tag-version --allow-same-version >nul
echo  Version remise a %AVANT%.

:FIN
echo.
pause
