# Odtwarzacz Yamaha RX-V481

Aplikacja dla Windows x64 i Linuksa x86-64. Otwiera jedno okno z YouTube we własnym silniku Chromium (Helium). W silnik wbudowany jest uBlock Origin. Profil aplikacji jest osobny. Możesz słuchać na laptopie albo wysyłać muzykę do amplitunera w sieci domowej.

## Pobieranie i wydania

Gotowe paczki dla Windows x64 i Linuksa x86-64 znajdziesz w [GitHub Releases](https://github.com/mleczakm/yamaha-player/releases/latest). Dostęp wymaga zalogowania na konto z dostępem do repozytorium. Plik `SHA256SUMS.txt` zawiera sumy kontrolne obu paczek.

[GitHub Actions](https://github.com/mleczakm/yamaha-player/actions/workflows/build.yml) buduje obie platformy po zmianach na `main`, w pull requestach oraz na żądanie. Archiwa z danego uruchomienia są dostępne przez trzy dni. Aby opublikować kolejne wydanie, zwiększ numer w pliku `VERSION` i prześlij zmianę na `main`. Po pomyślnym zakończeniu obu zadań workflow publikuje nową wersję wraz z paczkami w Releases.

## Uruchomienie

1. Rozpakuj całą paczkę. W Windows uruchom `Yamaha-Player.exe`, w Linuksie `./Yamaha-Player`. Katalogi `engine` i `bridge` muszą znajdować się obok programu.
2. Wybierz wyjście dźwięku. Możesz od razu sprawdzić odtwarzacz na **głośnikach laptopa**.
3. Wklej link YouTube lub wpisz tytuł i kliknij **Odtwórz**. Link prowadzi do filmu, tytuł otwiera wyszukiwanie. Odtwarzaczem sterujesz w tym samym oknie. Przycisk **Zatrzymaj i wróć** prowadzi do wyboru utworu. Jeżeli usługa wyświetli zgodę lub poprosi o uruchomienie filmu, użyj jej przycisków.
4. W sekcji **Odtwórz plik MP3** możesz wybrać lokalny plik do 64 MiB.

## Pierwsze połączenie z Yamahą

Podłącz laptop i amplituner do tej samej sieci domowej. Na amplitunerze włącz **Setup → Network → Network Standby → On** oraz **DMC Control → Enable**. Przy pierwszym wyszukiwaniu włącz amplituner, kliknij **Wyszukaj w sieci** i wybierz go z listy. Aplikacja zapamiętuje adres i wysyła polecenie wybudzenia przy następnym odtwarzaniu. Po zmianie adresu IP użyj ponownie wyszukiwania. Jeśli Windows zapyta o dostęp sieciowy programu, wybierz sieć prywatną.

Do testu sprzętu użyj najpierw krótkiego pliku MP3, potem utworu z YouTube. Plik ma znaną długość. Dźwięk z YouTube jest kodowany w trakcie odtwarzania do stereofonicznego MP3 44,1 kHz, 192 kb/s. Amplituner sam pobiera go po HTTP na polecenie DLNA. Bufor w odbiorniku może opóźnić początek odtwarzania. Gdy plik działa, a strumień milczy, oznacza to, że trzeba zweryfikować obsługę strumienia bez podanej długości na danym oprogramowaniu amplitunera. Panel sterowania jest dostępny tylko na laptopie.

Przy przekazywaniu dźwięku do Yamahy program przechwytuje wyłącznie odtwarzacz. Ustawienia domyślnych głośników i mikrofonu w systemie nie wymagają zmian.

## Rozwój na Linuksie

Z katalogu źródeł uruchom `python3 build.py linux`, a następnie `./dist/linux/Yamaha-Player`. Wersję dla Windows zbudujesz również na Linuksie przez `python3 build.py windows`. Budowanie wymaga Go 1.23+ oraz Pythona 3.12+. Skrypt pobiera przypiętą wersję silnika z repozytorium producenta i weryfikuje SHA-256. Wygenerowane katalogi w `dist` zawierają kompletną aplikację.

Kod Go obsługuje sieć, wybudzenie i uruchamianie okna. Katalog `web` zawiera panel lokalny, a `bridge` integrację audio w prywatnym profilu silnika. Pakiet nie wymaga instalowania rozszerzeń przez użytkownika.

Test integracyjny na Linuksie wykorzystuje sztuczny odbiornik w osobnej przestrzeni sieciowej i lokalną stronę z sygnałem audio. Instrukcję uruchomienia zawiera katalog `test` w źródłach.

## Komponenty i dokumentacja

- [Helium i jego komponent uBlock Origin](https://github.com/imputnet/helium), [kod komponentu uBlock Origin](https://github.com/imputnet/uBlock), [silnik dla Linuksa](https://github.com/imputnet/helium-linux/releases/tag/0.22.5.1), [silnik dla Windows](https://github.com/imputnet/helium-windows/releases/tag/0.22.5.1). Skuteczność filtrowania na YouTube zależy od serwisu i bieżących filtrów.
- Kodowanie MP3 wykorzystuje niezmieniony [lamejs 1.2.1](https://github.com/zhuker/lamejs) oparty na [LAME](https://lame.sourceforge.io/). Katalog `licenses` zawiera informacje licencyjne i źródła lamejs. Lista komponentów Chromium jest dostępna w silniku pod `chrome://credits`.
- [Instrukcja RX-V481, obsługa DLNA, formaty i ustawienia sieciowe](https://europe.yamaha.com/files/download/other_assets/5/794355/RX-V481_RX-V481D_Manual_English.pdf).
