# Test integracyjny na Linuksie

Zbuduj aplikację przez `python3 build.py linux`. Z katalogu `test` wykonaj `npm ci` i `./run.sh`. Potrzebne są Node.js, FFmpeg, Python, Xvfb, xauth, iproute2 i dostępne przestrzenie nazw użytkownika oraz sieci. Test tworzy tymczasowy profil aplikacji i własny odbiornik w odizolowanej sieci.

Testuje wykrywanie SSDP, polecenie wybudzenia, odtwarzanie i zatrzymanie przez DLNA, identyczność pliku MP3 oraz dekodowanie sygnału nagranego w ukrytym oknie odtwarzacza. Sprawdza też dodanie utworu z linku, samodzielne przejście kolejki do następnego utworu i zakończenie sesji razem z kolejką. Sprawdza też lokalny tryb odsłuchu oraz obecność aktywnego komponentu uBlock Origin. Na potrzeby automatyzacji strona YouTube jest zastępowana lokalną próbką dźwiękową.
