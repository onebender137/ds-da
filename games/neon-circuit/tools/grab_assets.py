#!/usr/bin/env python3
"""Neon Circuit — pull the RC-scale backyard asset kit from Poly Haven (all CC0).

Usage (from the ds-da repo root, on the neon-circuit-polish branch):
    python3 games/neon-circuit/tools/grab_assets.py games/neon-circuit/assets

What it grabs (2K): ground/wall textures as JPG maps (Diffuse, Normal GL, Rough, AO)
and a few props as glTF. Each slot lists preferred asset ids; if none exist it falls
back to a keyword search of Poly Haven's catalogue and takes the best match.
Writes assets/manifest.json listing exactly what it picked, so nothing is guesswork.
Skies are already in hand (qwantani sunrise/night); RC cars come from Sketchfab by hand.
Standard library only. Safe to re-run: files already on disk are skipped.
"""
import json, os, sys, urllib.request

API = "https://api.polyhaven.com"
UA = {"User-Agent": "DSDA-NeonCircuit-assetgrab/1.0 (ds-da.ca)"}
RES = "2k"

TEXTURES = {
    # slot:        (preferred ids,                                              fallback keywords)
    "grass":       (["aerial_grass_rock", "grass_path_2", "leafy_grass"],          ["grass"]),
    "concrete":    (["concrete_floor_worn_001", "concrete_floor_02", "concrete_pavement"], ["concrete floor", "concrete"]),
    "soil":        (["brown_mud_leaves_01", "forest_ground_04", "forrest_ground_01"], ["mud", "soil", "forest ground"]),
    "asphalt":     (["asphalt_02", "asphalt_01", "asphalt_track"],                 ["asphalt"]),
    "brick":       (["red_brick_03", "red_brick", "brick_wall_001"],               ["red brick", "brick"]),
    "pavers":      (["herringbone_pavement", "herringbone_pavement_02", "herringbone_pavement_03"], ["herringbone"]),
    "wood":        (["weathered_planks", "wood_planks", "wood_floor_deck"],        ["planks", "deck"]),
}
MAPS = {"Diffuse": "diff", "nor_gl": "nor", "Rough": "rough", "AO": "ao"}

# Cup 2 indoor kit (run with --kit indoor): floors, walls, rugs, furniture, an interior HDRI for light/reflections
INDOOR_TEXTURES = {
    "woodfloor": (["wood_floor_deck", "laminate_floor_02", "wood_floor"],          ["wood floor", "parquet", "laminate"]),
    "tiles":     (["floor_tiles_06", "kitchen_floor_tiles", "checkered_floor"],     ["floor tiles", "tiles"]),
    "carpet":    (["fabric_pattern_07", "carpet_02", "dirty_carpet"],               ["carpet", "rug", "fabric"]),
    "plaster":   (["painted_plaster_wall", "white_plaster_02", "plaster_grey_04"],  ["plaster", "painted wall"]),
    "garage":    (["concrete_floor_painted", "garage_floor", "concrete_floor_02"],  ["garage", "painted concrete", "concrete floor"]),
}
INDOOR_MODELS = {
    "sofa":     (["sofa_02", "sofa_03", "modern_sofa_01"], ["sofa", "couch"]),
    "armchair": (["armchair_01", "ArmChair_01", "chair_armchair"], ["armchair"]),
    "table":    (["coffee_table_round_01", "CoffeeTable_01", "wooden_table_02"], ["coffee table", "table"]),
    "shelf":    (["steel_frame_shelves_01", "bookshelf_01", "wooden_shelf"], ["shelf", "bookshelf"]),
    "lamp":     (["standing_lamp_01", "floor_lamp_01", "desk_lamp_arm_01"], ["lamp"]),
    "books":    (["book_encyclopedia_set_01", "books_01", "book_01"], ["book"]),
    "tools":    (["wooden_toolbox", "metal_toolbox_01", "jerrycan"], ["toolbox", "tool", "jerrycan"]),
}
INDOOR_HDRI = (["brown_photostudio_02", "small_empty_room_1", "lebombo"], ["indoor", "interior", "room"])

MODELS = {
    "plant":  (["potted_plant_01", "potted_plant_02", "potted_plant_04"], ["potted plant", "plant"]),
    "rocks":  (["rock_moss_set_01", "rock_moss_set_02", "namaqualand_boulder_02"], ["rock"]),
    "chair":  (["plastic_monobloc_chair_01", "outdoor_table_chair_set_01", "wooden_stool_01"], ["chair", "stool"]),
    "crate":  (["wooden_crate_01", "wooden_crate_02", "cardboard_box_01"], ["crate", "box"]),
}


def get_json(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
        return json.load(r)


def download(url, path):
    if os.path.exists(path) and os.path.getsize(path) > 0:
        return "skip"
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".part"
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=180) as r, open(tmp, "wb") as f:
        while True:
            b = r.read(1 << 16)
            if not b:
                break
            f.write(b)
    os.replace(tmp, path)
    return "ok"


def pick(catalog, prefer, keywords):
    for pid in prefer:
        if pid in catalog:
            return pid
    best, score = None, 0
    for aid, info in catalog.items():
        hay = (aid + " " + info.get("name", "") + " " + " ".join(info.get("tags", [])) + " " + " ".join(info.get("categories", []))).lower()
        s = sum(3 if k in info.get("name", "").lower() else 1 for k in keywords if k in hay)
        s += info.get("download_count", 0) / 1e7  # tie-break toward popular (usually better) assets
        if s > score:
            best, score = aid, s
    return best


def main():
    args = [x for x in sys.argv[1:] if not x.startswith("--")]
    out = args[0] if args else "assets"
    indoor = "--kit" in sys.argv and "indoor" in sys.argv
    global TEXTURES, MODELS
    if indoor:
        TEXTURES, MODELS = INDOOR_TEXTURES, INDOOR_MODELS
    manifest = {"source": "polyhaven.com (CC0)", "resolution": RES, "textures": {}, "models": {}}

    print("fetching catalogue…")
    tex_cat = get_json(API + "/assets?t=textures")
    mod_cat = get_json(API + "/assets?t=models")

    for slot, (prefer, kw) in TEXTURES.items():
        aid = pick(tex_cat, prefer, kw)
        if not aid:
            print(f"  ! {slot}: nothing found"); continue
        files = get_json(f"{API}/files/{aid}")
        got = {}
        for key, short in MAPS.items():
            try:
                url = files[key][RES]["jpg"]["url"]
            except KeyError:
                print(f"    - {slot}/{aid}: no {key} map at {RES}"); continue
            path = os.path.join(out, "tex", slot, f"{slot}_{short}.jpg")
            st = download(url, path)
            got[short] = os.path.relpath(path, out)
            print(f"  {slot:9s} {aid:32s} {short:5s} {st}")
        manifest["textures"][slot] = {"id": aid, "name": tex_cat[aid].get("name"), "maps": got}

    for slot, (prefer, kw) in MODELS.items():
        aid = pick(mod_cat, prefer, kw)
        if not aid:
            print(f"  ! {slot}: nothing found"); continue
        files = get_json(f"{API}/files/{aid}")
        try:
            g = files["gltf"][RES]["gltf"]
        except KeyError:
            print(f"    - {slot}/{aid}: no gltf at {RES}"); continue
        base = os.path.join(out, "models", slot)
        download(g["url"], os.path.join(base, f"{aid}.gltf"))
        for rel, inc in g.get("include", {}).items():
            download(inc["url"], os.path.join(base, rel))
        print(f"  {slot:9s} {aid:32s} gltf  ok ({len(g.get('include', {}))} extra files)")
        manifest["models"][slot] = {"id": aid, "name": mod_cat[aid].get("name"), "gltf": os.path.relpath(os.path.join(base, f"{aid}.gltf"), out)}

    if indoor:
        hdr_cat = get_json(API + "/assets?t=hdris")
        aid = pick(hdr_cat, *INDOOR_HDRI)
        if aid:
            files = get_json(f"{API}/files/{aid}")
            url = files["hdri"][RES]["hdr"]["url"]
            download(url, os.path.join(out, "hdri", f"{aid}_{RES}.hdr"))
            manifest["hdri"] = {"id": aid, "name": hdr_cat[aid].get("name")}
            print(f"  hdri      {aid:32s} hdr   ok")
    os.makedirs(out, exist_ok=True)
    with open(os.path.join(out, "manifest.json"), "w") as f:
        json.dump(manifest, f, indent=1)
    total = sum(os.path.getsize(os.path.join(dp, fn)) for dp, _, fns in os.walk(out) for fn in fns)
    print(f"\ndone — {total/1e6:.1f} MB in {out}  (manifest.json lists every pick)")


if __name__ == "__main__":
    main()
