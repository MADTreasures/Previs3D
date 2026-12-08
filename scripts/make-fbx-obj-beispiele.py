# Wandelt die eigenen Beispielmodelle aus `beispiel-assets/` mit Blender nach FBX und OBJ um.
#
#   beispiel-assets/blockfigur.fbx          Figur mit Skelett, eingebetteter Textur und den Clips
#                                           "Winken" und "Kniebeuge" (binäres FBX 7.4)
#   beispiel-assets/kiste-obj/kiste.obj     Kiste als Wavefront OBJ mit Materialdatei (.mtl) und Textur (.png)
#   tests/e2e/modelle/kiste-textur.fbx      Kiste als FBX mit Textur als eigener Datei (kiste_farbe.png)
#   tests/e2e/modelle/fahne.fbx             Fahne mit eigenem, nicht menschlichem Skelett und Clip "Wehen"
#   tests/e2e/modelle/blockfigur-fbx-gelenke.json
#                                           Gelenklagen der Blockfigur je Clip und Frame, wie Blender sie beim
#                                           Export auswertet – Bezug für die Prüfung des FBX-Imports
#
# Aufruf (Blender 4.0 oder neuer):
#
#   blender -b --factory-startup --python scripts/make-fbx-obj-beispiele.py
#
# Blender gehört nicht zu den Abhängigkeiten des Projekts. Die Dateien liegen fertig im Repository und
# müssen nur neu erzeugt werden, wenn sich die Beispielmodelle ändern (npm run assets:beispiele).

import json
import os
import shutil

import bpy

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BEISPIELE = os.path.join(ROOT, "beispiel-assets")
MODELLE = os.path.join(ROOT, "tests", "e2e", "modelle")


def lade(pfad, bildname=None):
    """Leere Szene, dann die glTF-Datei importieren und für den Export aufräumen."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=pfad)
    szene = bpy.context.scene
    szene.render.fps = 24
    szene.render.fps_base = 1.0
    # Der glTF-Import legt Hilfsobjekte für die Knochendarstellung an; sie gehören nicht zum Modell.
    for sammlung in list(bpy.data.collections):
        if sammlung.name.startswith("glTF_not_exported"):
            for objekt in list(sammlung.objects):
                bpy.data.objects.remove(objekt, do_unlink=True)
            bpy.data.collections.remove(sammlung)
    # Clips heißen nach dem Import "<Clip>_<Objekt>"; im FBX sollen sie ihren ursprünglichen Namen tragen.
    for aktion in bpy.data.actions:
        for objekt in bpy.data.objects:
            endung = "_" + objekt.name
            if aktion.name.endswith(endung):
                aktion.name = aktion.name[: -len(endung)]
                break
    # Eingebettete Bilder haben keinen Dateinamen; ohne ihn bekäme die Textur im FBX keine Endung.
    if bildname:
        for bild in bpy.data.images:
            if bild.packed_file is not None and not bild.filepath:
                bild.name = bildname
                bild.filepath_raw = "//" + bildname
    # Nach dem Import ist der erste Clip aktiv und seine Pose eingestellt. Der FBX-Export backt Knochen,
    # die ein Clip nicht bewegt, in der gerade eingestellten Pose – das soll die Ruhepose sein, wie in glTF.
    for objekt in bpy.data.objects:
        if objekt.type == "ARMATURE":
            ruhepose(objekt)


def ruhepose(skelett):
    """Löst den aktiven Clip und stellt alle Knochen in die Ruhepose."""
    if skelett.animation_data is not None:
        skelett.animation_data.action = None
    for knochen in skelett.pose.bones:
        knochen.location = (0.0, 0.0, 0.0)
        knochen.rotation_quaternion = (1.0, 0.0, 0.0, 0.0)
        knochen.rotation_euler = (0.0, 0.0, 0.0)
        knochen.scale = (1.0, 1.0, 1.0)
    bpy.context.view_layer.update()


def gelenk_referenz(ziel, frames):
    """Schreibt die Gelenklagen je Clip und Frame, wie Blender sie auswertet (Meter, Y oben, wie in glTF)."""
    szene = bpy.context.scene
    skelett = next(o for o in bpy.data.objects if o.type == "ARMATURE")
    clips = {}
    for aktion in bpy.data.actions:
        ruhepose(skelett)
        skelett.animation_data.action = aktion
        lagen = {}
        for frame in frames:
            if frame > aktion.frame_range[1]:
                continue
            szene.frame_set(frame)
            bpy.context.view_layer.update()
            lagen[str(frame)] = {}
            for knochen in skelett.pose.bones:
                kopf = skelett.matrix_world @ knochen.head
                lagen[str(frame)][knochen.name] = [round(kopf.x, 6), round(kopf.z, 6), round(-kopf.y, 6)]
        clips[aktion.name] = lagen
    ruhepose(skelett)
    szene.frame_set(0)
    daten = {
        "beschreibung": "Gelenklagen der Blockfigur (Knochenanfang, Weltkoordinaten in Metern, Y oben), "
        "von Blender aus beispiel-assets/blockfigur.glb ausgewertet – derselbe Stand, den blockfigur.fbx enthält.",
        "erzeugtMit": "scripts/make-fbx-obj-beispiele.py",
        "fps": 24,
        "clips": clips,
    }
    with open(ziel, "w", encoding="utf-8") as datei:
        json.dump(daten, datei, ensure_ascii=False, separators=(",", ":"))
        datei.write("\n")


def als_fbx(ziel, texturen_einbetten):
    os.makedirs(os.path.dirname(ziel), exist_ok=True)
    bpy.ops.export_scene.fbx(
        filepath=ziel,
        use_selection=False,
        object_types={"ARMATURE", "MESH", "EMPTY"},
        add_leaf_bones=False,
        bake_anim=True,
        bake_anim_use_all_bones=True,
        bake_anim_use_nla_strips=False,
        bake_anim_use_all_actions=True,
        bake_anim_force_startend_keying=True,
        bake_anim_step=1.0,
        bake_anim_simplify_factor=0.0,
        path_mode="COPY",
        embed_textures=texturen_einbetten,
        axis_forward="-Z",
        axis_up="Y",
    )


def als_obj(ziel):
    os.makedirs(os.path.dirname(ziel), exist_ok=True)
    bpy.ops.wm.obj_export(
        filepath=ziel,
        export_selected_objects=False,
        export_materials=True,
        export_pbr_extensions=True,
        export_normals=True,
        export_uv=True,
        export_triangulated_mesh=False,
        path_mode="COPY",
        forward_axis="NEGATIVE_Z",
        up_axis="Y",
    )


lade(os.path.join(BEISPIELE, "blockfigur.glb"), "blockfigur_farbe.png")
gelenk_referenz(os.path.join(MODELLE, "blockfigur-fbx-gelenke.json"), range(0, 48, 6))
als_fbx(os.path.join(BEISPIELE, "blockfigur.fbx"), True)

lade(os.path.join(BEISPIELE, "kiste", "kiste.gltf"))
als_obj(os.path.join(BEISPIELE, "kiste-obj", "kiste.obj"))
# Die Materialdatei nennt die Textur beim Namen; sie gehört neben die OBJ-Datei.
textur = os.path.join(BEISPIELE, "kiste-obj", "kiste_farbe.png")
if not os.path.exists(textur):
    shutil.copyfile(os.path.join(BEISPIELE, "kiste", "kiste_farbe.png"), textur)

lade(os.path.join(BEISPIELE, "kiste", "kiste.gltf"))
als_fbx(os.path.join(MODELLE, "kiste-textur.fbx"), False)

lade(os.path.join(BEISPIELE, "fahne.glb"), "fahne_farbe.png")
als_fbx(os.path.join(MODELLE, "fahne.fbx"), True)

print("Fertig.")
