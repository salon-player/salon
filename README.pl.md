<p align="center"><img src="branding/banner.svg" alt="Salon" width="640"></p>

# Salon

[Strona projektu](https://salon-player.github.io/pl/) · [English](README.md)

Spokojny odtwarzacz muzyki do salonu. Salon wyszukuje muzykę na YouTube, prowadzi kolejkę słuchania i odtwarza ją na laptopie albo przesyła do amplitunera Yamaha w sieci domowej. Powstał z myślą o muzyce klasycznej, jazzie i innym niespiesznym słuchaniu, a nie o imprezach.

Aplikacja działa na Windows x64, macOS 12 lub nowszym (Apple Silicon i Intel) oraz Linuksie x86-64. Otwiera jedno okno we własnym silniku [Helium](https://github.com/imputnet/helium) z wbudowanym komponentem uBlock Origin. Profil aplikacji jest oddzielony od Twojej przeglądarki. Nie trzeba zakładać konta ani instalować rozszerzeń.

## Pobieranie i wydania

Gotowe paczki dla Windows x64, macOS (Apple Silicon i Intel) oraz Linuksa x86-64 znajdziesz w [GitHub Releases](https://github.com/salon-player/salon/releases/latest). Plik `SHA256SUMS.txt` zawiera ich sumy kontrolne.

[GitHub Actions](https://github.com/salon-player/salon/actions/workflows/build.yml) buduje wszystkie platformy po zmianach na `main`, w pull requestach oraz na żądanie. Archiwa z danego uruchomienia są dostępne przez trzy dni. Aby opublikować kolejne wydanie, zwiększ numer w pliku `VERSION` i prześlij zmianę na `main`. Po pomyślnym zakończeniu obu zadań workflow publikuje nową wersję wraz z paczkami w Releases.

## Uruchomienie

1. Rozpakuj całą paczkę. W Windows uruchom `Salon.exe`, w Linuksie `./Salon`; katalogi `engine` i `bridge` muszą znajdować się obok programu. Na Macu przenieś `Salon.app` do Aplikacji i otwórz go. Aplikacja nie jest poświadczona przez Apple, więc za pierwszym razem macOS odmówi jej otwarcia: wybierz **Otwórz mimo to** w Ustawieniach systemowych → Prywatność i ochrona.
2. Wybierz wyjście dźwięku w prawym górnym rogu. Możesz od razu sprawdzić odtwarzacz na **głośnikach laptopa**.
3. Wpisz kompozytora, utwór lub wykonawcę i naciśnij Enter. Klawisz `/` przenosi do pola wyszukiwania. Wyniki możesz zawęzić do **długich form** (ponad 20 minut) albo do **albumów i playlist**. Wklejony link YouTube otwiera od razu film lub playlistę.
4. Przy każdym wyniku są trzy przyciski: **graj teraz**, **jako następny** i **na koniec kolejki**. Album otworzysz przyciskiem **Otwórz**, a potem zagrasz od początku albo dodasz w całości.
5. Kolejka po prawej pokazuje przewidywany początek każdego utworu, łączny czas i godzinę zakończenia. **Przegląd kolejki** zawiera najdłuższy utwór, długie formy, powtórzenia i udział kanałów. Kolejność zmienisz przeciąganiem, a kolejkę możesz przetasować lub powtarzać. Kolejka, ostatnie wyszukiwania, wybrane wyjście i filtr wracają przy następnym uruchomieniu. Utwór przerwany zamknięciem Salonu wraca na początek kolejki i gra dalej od miejsca, w którym przerwano.
6. Pasek na dole steruje odtwarzaniem: pauza (także spacją), poprzedni i następny utwór, zatrzymanie i przewijanie. Odtwarzaniem sterujesz też z panelu multimediów systemu (MPRIS w Linuksie, nakładka multimediów w Windows, Teraz odtwarzane w macOS) i klawiszami multimedialnymi; poprzedni i następny utwór pochodzą z kolejki Salonu, a nie z propozycji YouTube. Gdy okno Salonu jest w tle, powiadomienie od Salonu (z jego nazwą i ikoną) pokazuje każdy nowy utwór z miniaturą, a w Linuksie także przycisk przejścia do następnego. W macOS powiadomienie pochodzi od silnika. YouTube gra w osobnym, zminimalizowanym oknie odtwarzacza. Przycisk **Pokaż wideo** je otwiera, gdy chcesz zobaczyć obraz albo YouTube poprosi o potwierdzenie.
7. **Historia słuchania** pokazuje utwory pogrupowane według dni, z godziną odtworzenia i liczbą odtworzeń. Każdy można zagrać ponownie, jako następny albo dodać na koniec kolejki.
8. Przycisk **Radio** obok rodzajów wyników otwiera radio internetowe: tysiące stacji z otwartego katalogu [radio-browser.info](https://www.radio-browser.info/), wyszukiwanych po nazwie, mieście albo gatunku, z popularnymi stacjami Twojego kraju, ulubionymi i ostatnio słuchanymi. Tytuł nadawanego utworu jest widoczny i ogłaszany jak nowy utwór. Stacje grają na głośnikach laptopa albo na amplitunerze; Salon przekazuje ich strumienie dalej, więc działają stacje HTTP i HTTPS w formatach MP3, AAC, Ogg i Opus. Następny utwór wraca z radia do kolejki.
9. Przycisk **Plik MP3** odtwarza lokalny plik do 64 MiB. Przycisk ◐ w nagłówku przełącza motyw: automatyczny, ciemny albo jasny.
10. **Ustawienia** (koło zębate w prawym górnym rogu): język, motyw, przywracanie kolejki, wznawianie przerwanego utworu, powiadomienia, zapisywanie historii, zapomnienie amplitunera oraz czyszczenie historii, ostatnich wyszukiwań i zapisanych wyników. Język (polski albo angielski) domyślnie wynika z ustawień systemu; zmienna `SALON_LANG=pl` lub `SALON_LANG=en` wymusza go niezależnie od ustawień.

Poza rejestracją powiadomień w Windows (zob. niżej) Salon nie zmienia ustawień systemu. Swoje dane trzyma w trzech miejscach, widocznych na dole okna ustawień:

| | Windows | Linux | macOS |
| --- | --- | --- | --- |
| Ustawienia i zapamiętany amplituner (`settings.json`) | `%APPDATA%\salon-player` | `~/.config/salon-player` | `~/Library/Application Support/salon-player` |
| Kolejka i przerwany utwór (`state.json`), historia (`history.json`), profil silnika | `%LOCALAPPDATA%\salon-player` | `~/.local/state/salon-player` | `~/Library/Application Support/salon-player` |
| Zapisane wyniki wyszukiwania i pamięć podręczna silnika, do usunięcia bez szkody | `%LOCALAPPDATA%\salon-player\Cache` | `~/.cache/salon-player` | `~/Library/Caches/salon-player` |

W Linuksie obowiązują zmienne `XDG_CONFIG_HOME`, `XDG_STATE_HOME` i `XDG_CACHE_HOME`. Dla **wersji przenośnej**, np. na pendrivie, utwórz katalog `data` obok programu (na Macu obok `Salon.app`): Salon zapisze wtedy wszystko tam, a nic w profilu użytkownika. Zmienna `SALON_HOME` wskazuje taki katalog wprost. Pliki Salonu 0.3 (katalog `Salon`) i wcześniejszego „Odtwarzacza Yamaha” zostają przeniesione automatycznie przy pierwszym uruchomieniu.

Aby powiadomienia nosiły jego nazwę, Salon rejestruje się w Windows dla bieżącego użytkownika (`HKCU\Software\Classes\AppUserModelId\SalonPlayer`). Aby odinstalować Salon, usuń rozpakowany katalog (na Macu `Salon.app`), katalogi `salon-player` wymienione powyżej oraz, w Windows, ten klucz rejestru.

## Pierwsze połączenie z Yamahą

Podłącz laptop i amplituner do tej samej sieci domowej. Na amplitunerze włącz **Setup → Network → Network Standby → On** oraz **DMC Control → Enable**. Przy pierwszym wyszukiwaniu włącz amplituner, kliknij **Szukaj w sieci** i wybierz go z listy. Aplikacja zapamiętuje adres i wysyła polecenie wybudzenia przy następnym odtwarzaniu. Po zmianie adresu IP użyj ponownie wyszukiwania. Jeśli Windows zapyta o dostęp sieciowy programu, wybierz sieć prywatną.

Do testu sprzętu użyj najpierw krótkiego pliku MP3, potem utworu z YouTube. Plik ma znaną długość. Dźwięk z YouTube jest kodowany w trakcie odtwarzania do stereofonicznego MP3 44,1 kHz, 192 kb/s i płynie jednym ciągłym strumieniem także między utworami. Amplituner sam pobiera go po HTTP na polecenie DLNA. Bufor w odbiorniku może opóźnić początek odtwarzania. Gdy plik działa, a strumień milczy, oznacza to, że trzeba zweryfikować obsługę strumienia bez podanej długości na danym oprogramowaniu amplitunera.

Przy przekazywaniu dźwięku do Yamahy program przechwytuje wyłącznie własny odtwarzacz. Ustawienia domyślnych głośników i mikrofonu w systemie nie wymagają zmian. Aplikację sprawdzono z modelem RX-V481 ([instrukcja: DLNA, formaty i ustawienia sieciowe](https://europe.yamaha.com/files/download/other_assets/5/794355/RX-V481_RX-V481D_Manual_English.pdf)).

## Rozwój

Z katalogu źródeł uruchom `python3 build.py linux`, a następnie `./dist/linux/Salon`. Wersję dla Windows zbudujesz również na Linuksie przez `python3 build.py windows`. Aplikację na macOS (`python3 build.py macos-arm64` lub `macos-x64`) buduje się na Macu, bo jest kopiowana z obrazu dysku silnika i tam podpisywana; wynik to `dist/macos-arm64/Salon.app`. Budowanie wymaga Go 1.23+ oraz Pythona 3.12+. Skrypt pobiera przypiętą wersję silnika z repozytorium producenta i weryfikuje SHA-256. Wygenerowane katalogi w `dist` zawierają kompletną aplikację.

Kod Go obsługuje sieć, wybudzenie, uruchamianie okna i wyszukiwanie w YouTube bez klucza API. Katalog `web` zawiera panel z kolejką, a `bridge` okno odtwarzacza i integrację audio w prywatnym profilu silnika. Testy jednostkowe uruchomisz przez `go test ./...`. Na Macu `test/macos-smoke.sh dist/macos-arm64/Salon.app` sprawdza, czy aplikacja uruchamia silnik z panelem Salonu. Test integracyjny na Linuksie wykorzystuje sztuczny odbiornik w osobnej przestrzeni sieciowej; instrukcję zawiera [test/README.md](test/README.md).

## Podpisywanie kodu i prywatność

Zasady podpisywania wydań dla Windows ([code signing policy](https://salon-player.github.io/pl/code-signing/)) oraz [polityka prywatności](https://salon-player.github.io/pl/privacy/) są opisane na stronie projektu. W skrócie: Salon nie ma telemetrii ani kont, a z YouTube, katalogiem stacji radio-browser.info, słuchanymi stacjami i urządzeniami w sieci domowej łączy się tylko wtedy, gdy wyszukujesz, odtwarzasz albo szukasz amplitunera. Ustawienia, kolejka, historia słuchania, ulubione stacje i zapisane wyniki zostają wyłącznie na Twoim komputerze; historię można wyłączyć i wyczyścić w ustawieniach.

## Komponenty i licencje

- [Helium i jego komponent uBlock Origin](https://github.com/imputnet/helium), [kod komponentu uBlock Origin](https://github.com/imputnet/uBlock), [silnik dla Linuksa](https://github.com/imputnet/helium-linux/releases/tag/0.22.5.1), [silnik dla Windows](https://github.com/imputnet/helium-windows/releases/tag/0.22.5.1), [silnik dla macOS](https://github.com/imputnet/helium-macos/releases/tag/0.22.5.1). Skuteczność filtrowania na YouTube zależy od serwisu i bieżących filtrów.
- Kodowanie MP3 wykorzystuje niezmieniony [lamejs 1.2.1](https://github.com/zhuker/lamejs) oparty na [LAME](https://lame.sourceforge.io/). Katalog `licenses` zawiera informacje licencyjne i źródła lamejs. Lista komponentów Chromium jest dostępna w silniku pod `chrome://credits`.

Salon jest udostępniany na licencji [GNU Affero General Public License v3.0](LICENSE).

Yamaha jest znakiem towarowym Yamaha Corporation. Salon jest niezależnym projektem, niezwiązanym z firmą Yamaha ani z YouTube.
