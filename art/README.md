# How the office was made

The game loads finished files from `public/models/`. You only need this folder to change them.

| Script | Makes |
| --- | --- |
| `textures.py` | Wood, carpet, brick, art, book spines (and `src/client/spines.json`) and other surface pictures |
| `outside.py` | Grass, streets, shop fronts, clouds and leaves for the view from the windows |
| `shapes.py`, `furniture.py` | The modelling kit and every piece of furniture and weapon |
| `build_office.py` | The rooms, with light worked out by Blender's Cycles, `src/client/office.json` and `src/client/heights.json` |
| `build_people.py` | The thirteen people |

    pip install bpy numpy pillow scipy pyoidn cffi
    python art/textures.py work/textures
    (cd art && python outside.py ../public/models/outside)
    python art/build_office.py --textures work/textures --cache work/light --samples 32 --atlas 1536
    python art/build_people.py --makehuman DIR --wardrobe DIR

`src/client/layout.json` is the floor plan, shared by the game and `build_office.py`.
After changing it, run `build_office.py` again.

## Where things come from

- Rooms, furniture, weapons and surface pictures are made by these scripts.
- People: body, faces, skin, hair and clothes are from [MakeHuman](https://github.com/makehumancommunity/makehuman)
  and its community (CC0 1.0), including clothes by Toigo and hair by Toigo and CulturaLibre,
  as packed with a Mixamo-style skeleton by [HumanForge](https://github.com/abdulrehman043/humanforge)
  (its `assets/human` folder, CC0 1.0).
