# Three-archetype authoring fixtures

`authoring.py` authors one brief on three rigs so the acceptance pair does not
exercise a humanoid only:

| Archetype | Shape | Moving bone | Locked bone | Locked attachment |
| --- | --- | --- | --- | --- |
| `biped` | hips, spine, chest, neck, head, two arms, two legs (14 nodes) | `spine` | `forearm_l` | `trim.individual` |
| `nonhuman` | body, neck, head, tail, four two-bone legs (13 nodes) | `neck` | `tail` | `trim.individual` |
| `mechanical` | base, column, boom, elbow, wrist, two claw fingers (8 nodes) | `column` | `elbow` | `trim.individual` |

Everything is plain numbers composed with the file's own affine math, so the
checks compare the shipped document store and sampler against arithmetic they
do not share. Nothing imports a production module, a browser or a model.

Every project carries one rest clip (`hold`, no tracks) and one authored clip
(`swing`, three rotation keys on the archetype's moving bone), the locked bone
and attachment above, and two art slots. Each slot holds two attachments that
sample the *same* pixels two ways:

- an individual 8x8 PNG;
- one region of a packed 24x8 page, at a non-zero offset, with one unused tile
  left in the page so a region mistake lands on a visible colour.

`build` writes each project twice: `<archetype>/` defaults to the individual
attachments and `<archetype>-packed/` defaults to the packed regions. The
browser half opens both and compares the rendered stage pixels, so the packed
region and the individual image have to draw the same picture.

## Run

```sh
python3 reference/acceptance/fixtures/authoring.py build runs/acceptance/fixtures
```

`build` prints the archetypes, the document paths and the clip and skin names,
and it writes `expected.json` beside the project folders: the editable
hierarchy, the independently composed local and rest worlds, the swing worlds at
0, 0.25, 0.5 and 1 s, the locks, the slot regions and the tile colours. The run
is deterministic and writes nothing outside the directory it is given.

The pair that consumes these fixtures is
[the acceptance pair](../README.md#three-archetype-authoring).
