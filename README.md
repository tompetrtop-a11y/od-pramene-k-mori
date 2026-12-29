# Od pramene k moři

Interaktivní mapa řek Evropy a Blízkého východu. Vyberete řeku v mapě nebo podle názvu a uvidíte její přítoky až k pramenům, cestu k moři a plochu, ze které sbírá vodu. Součástí jsou žebříčky podle průtoku, délky a povodí.

Web je čistě statický a leží ve složce `docs/`, odkud ho zveřejňuje GitHub Pages.

## Místní spuštění

Potřebuje Node.js 22 nebo novější, žádné balíčky se neinstalují.

```
node server.mjs
```

Potom otevřete http://localhost:8123.

## Nové sestavení dat

Z [hydrosheds.org](https://www.hydrosheds.org) stáhněte `HydroRIVERS_v10_eu_shp.zip` a `hybas_eu_lev12_v1c.zip` a rozbalte je do `raw/rivers/x/` a `raw/basins/x/`. Pak spusťte postupně:

```
node build/1-wikidata.mjs   # názvy, prameny a ústí z Wikidat
node build/2-network.mjs    # strom toků a přiřazení názvů
node build/3-tiles.mjs      # mapové dlaždice
node build/4-check.mjs      # kontrola proti známým řekám
```

Kroky 2 a 3 je nutné spouštět vždy oba, dlaždice odkazují na číslování z kroku 2. Složka `raw/` do repozitáře nepatří, licence původní data samostatně šířit nedovoluje.

## Data a licence

Soubory v `docs/data/` a `docs/tiles/` jsou odvozené z HydroRIVERS a HydroBASINS a řídí se licenční smlouvou HydroSHEDS. Nejsou volně licencované a nesmí se šířit samostatně. Úplné podmínky, povinné uvedení zdroje a citace jsou v [docs/o-datech.html](docs/o-datech.html).

Knihovna MapLibre GL JS v `docs/vendor/` má vlastní licenci v `docs/vendor/LICENSE.txt`.
