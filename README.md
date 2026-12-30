# Od pramene k moři

Interaktivní mapa řek a vodních ploch Evropy a Blízkého východu. Vyberete řeku nebo jezero v mapě nebo podle názvu a uvidíte její přítoky až k pramenům, cestu k moři a plochu, ze které sbírá vodu. Součástí jsou žebříčky podle průtoku, délky a povodí, u vodních ploch podle rozlohy, objemu, hloubky a povodí.

Web je čistě statický a leží ve složce `docs/`, odkud ho zveřejňuje GitHub Pages.

## Místní spuštění

Potřebuje Node.js 22 nebo novější, žádné balíčky se neinstalují.

```
node server.mjs
```

Potom otevřete http://localhost:8123.

## Nové sestavení dat

Z [hydrosheds.org](https://www.hydrosheds.org) stáhněte `HydroRIVERS_v10_eu_shp.zip` a `hybas_eu_lev12_v1c.zip` a rozbalte je do `raw/rivers/x/` a `raw/basins/x/`. K tomu `HydroLAKES_polys_v10_shp.zip` do `raw/lakes/x/`. Pak spusťte postupně:

```
node build/1-wikidata.mjs   # názvy, prameny a ústí z Wikidat
node build/1b-lake-names.mjs # názvy vodních ploch z Wikidat
node build/1c-lakes.mjs     # napojení vodních ploch na říční síť
node build/1d-osm-names.mjs # názvy toků z OpenStreetMap po čtvercích, trvá hodiny
node build/2-network.mjs    # strom toků a přiřazení názvů
node build/2b-osm-names.mjs # doplnění chybějících názvů a občasných toků
node build/3-tiles.mjs      # mapové dlaždice
node build/3b-countries.mjs # přehled zemí, hranice z Natural Earth v raw/ne/countries.geojson
node build/4-check.mjs      # kontrola proti známým řekám
node build/5-check-lakes.mjs # kontrola proti známým jezerům a nádržím
```

Kroky 2, 2b a 3 je nutné spouštět vždy všechny, dlaždice odkazují na číslování z kroku 2. Složka `raw/` do repozitáře nepatří, licence původní data samostatně šířit nedovoluje.

## Data a licence

Soubory v `docs/data/` a `docs/tiles/` jsou odvozené z HydroRIVERS a HydroBASINS a řídí se licenční smlouvou HydroSHEDS. Nejsou volně licencované a nesmí se šířit samostatně. Výjimkou jsou `docs/data/lakes.json.gz` (z HydroLAKES, CC BY 4.0) a `docs/data/osm-names.json.gz` (z OpenStreetMap, ODbL 1.0). Úplné podmínky, povinné uvedení zdroje a citace jsou v [docs/o-datech.html](docs/o-datech.html).

Knihovna MapLibre GL JS v `docs/vendor/` má vlastní licenci v `docs/vendor/LICENSE.txt`.
