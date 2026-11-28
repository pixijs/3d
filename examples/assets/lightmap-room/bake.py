"""
Builds the light-map room, bakes its lighting with Cycles and exports it: `room.glb` (the room on two UV sets, the
second the bake's unwrap) and `room-light.png` (the baked light, linear, 8 bits, 512 square: baked light is soft, so
more texels only add file size).

Run from the repo root, with Blender 4.3 or later:

    /Applications/Blender.app/Contents/MacOS/Blender --background --factory-startup \
        --python examples/assets/lightmap-room/bake.py

The bake is Cycles' Diffuse pass with Direct and Indirect on and Color off: the light arriving at each texel, as the
radiance a white surface sends back. The lights keep it under 1, so the PNG stores it as is, and a Material3D light map
at intensity pi gives back what Cycles renders.
"""

import math
import os

import bpy
import numpy as np

OUT_DIR = os.path.dirname(os.path.abspath(__file__))
LIGHT_SIZE = 512
SAMPLES = int(os.environ.get("BAKE_SAMPLES", 1024))
# Blender bakes each object on its own and fills its margin knowing only its own faces, so islands sit further apart
# than twice the margin, or one object's margin paints over its neighbour.
BAKE_MARGIN = 4
ISLAND_GAP = 12 / LIGHT_SIZE

ROOM = {"width": 6.0, "depth": 5.0, "height": 3.0, "wall": 0.2}


def linear(hex_colour):
    def channel(c):
        c /= 255
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

    return (channel(hex_colour >> 16 & 255), channel(hex_colour >> 8 & 255), channel(hex_colour & 255), 1.0)


def material(name, colour, texture=None):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = linear(colour)
    bsdf.inputs["Roughness"].default_value = 1.0
    if texture:
        node = mat.node_tree.nodes.new("ShaderNodeTexImage")
        node.image = texture
        uv = mat.node_tree.nodes.new("ShaderNodeUVMap")
        uv.uv_map = "UVMap"
        mat.node_tree.links.new(uv.outputs["UV"], node.inputs["Vector"])
        mat.node_tree.links.new(node.outputs["Color"], bsdf.inputs["Base Color"])
    return mat


def box(name, size, location, mat):
    bpy.ops.mesh.primitive_cube_add(size=1, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.scale = size
    bpy.ops.object.transform_apply(scale=True)
    obj.data.materials.append(mat)
    return obj


def cut(target, size, location):
    bpy.ops.mesh.primitive_cube_add(size=1, location=location)
    cutter = bpy.context.object
    cutter.scale = size
    modifier = target.modifiers.new("cut", "BOOLEAN")
    modifier.object = cutter
    modifier.operation = "DIFFERENCE"
    bpy.context.view_layer.objects.active = target
    bpy.ops.object.modifier_apply(modifier="cut")
    bpy.data.objects.remove(cutter)


def planks():
    """Boards a quarter of a metre wide and a metre long, their ends staggered; the floor repeats it once a metre"""
    size = 256
    board = size // 4
    tones = [0xFFFFFF, 0xF6EFF8, 0xFBF4F7, 0xF1ECF9]
    pixels = np.empty((size, size, 4), dtype=np.float32)
    for i in range(4):
        column = pixels[:, i * board : (i + 1) * board]
        column[:] = linear(tones[i])
        column[:, :2] = linear(0xB79CF9)
        joint = (i * 3 % 4) * board
        column[joint : joint + 2] = linear(0xB79CF9)
    image = bpy.data.images.new("planks", size, size)
    image.pixels.foreach_set(pixels.ravel())
    image.filepath_raw = os.path.join(bpy.app.tempdir, "planks.png")
    image.file_format = "PNG"
    image.save()
    image.pack()
    return image


def build():
    w, d, h, t = ROOM["width"], ROOM["depth"], ROOM["height"], ROOM["wall"]
    wall_mat = material("wall", 0xB79CF9)
    side_mat = material("side wall", 0xF3F1F7)
    floor_mat = material("floor", 0xFFFFFF, planks())

    bpy.ops.mesh.primitive_plane_add(size=1)
    floor = bpy.context.object
    floor.name = "floor"
    floor.scale = (w, d, 1)
    bpy.ops.object.transform_apply(scale=True)
    floor.data.materials.append(floor_mat)
    for loop in floor.data.uv_layers["UVMap"].data:
        loop.uv = (loop.uv[0] * w, loop.uv[1] * d)

    back = box("back wall", (w + t, t, h), (-t / 2, d / 2 + t / 2, h / 2), wall_mat)
    left = box("left wall", (t, d, h), (-w / 2 - t / 2, 0, h / 2), side_mat)
    cut(left, (t * 3, 1.6, 1.5), (-w / 2 - t / 2, -0.2, 1.65))

    wood = material("table", 0xF2A65A)
    box("table top", (1.6, 0.9, 0.08), (0.9, 0.6, 0.76), wood)
    for x in (0.2, 1.6):
        for y in (0.25, 0.95):
            box("table leg", (0.08, 0.08, 0.72), (x, y, 0.36), wood)

    crate = material("crate", 0x8B5CF6)
    box("crate", (0.8, 0.8, 0.8), (2.2, 1.9, 0.4), crate)
    box("crate", (0.55, 0.55, 0.55), (2.15, 1.85, 1.075), crate)

    bpy.ops.mesh.primitive_uv_sphere_add(radius=0.45, location=(-0.9, -0.9, 0.45), segments=48, ring_count=24)
    ball = bpy.context.object
    ball.name = "ball"
    bpy.ops.object.shade_smooth()
    ball.data.materials.append(material("ball", 0xE91E63))


def light():
    world = bpy.data.worlds.new("sky")
    bpy.context.scene.world = world
    world.use_nodes = True
    background = world.node_tree.nodes["Background"]
    background.inputs["Color"].default_value = (0.75, 0.82, 1.0, 1.0)
    background.inputs["Strength"].default_value = 0.36

    bpy.ops.object.light_add(type="SUN")
    sun = bpy.context.object
    sun.data.energy = 2.4
    sun.data.color = (1.0, 0.93, 0.82)
    sun.data.angle = math.radians(2.0)
    sun.rotation_euler = (math.radians(58), 0, math.radians(-125))


def unwrap_light_uvs(meshes):
    for obj in meshes:
        obj.data.uv_layers.new(name="Lightmap")
        obj.data.uv_layers.active = obj.data.uv_layers["Lightmap"]

    bpy.ops.object.select_all(action="DESELECT")
    for obj in meshes:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=ISLAND_GAP, area_weight=1.0)
    bpy.ops.uv.select_all(action="SELECT")
    bpy.ops.uv.average_islands_scale()
    bpy.ops.uv.pack_islands(rotate=True, margin_method="FRACTION", margin=ISLAND_GAP)
    bpy.ops.object.mode_set(mode="OBJECT")


def bake(meshes):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    prefs = bpy.context.preferences.addons["cycles"].preferences
    prefs.compute_device_type = "METAL"
    prefs.get_devices()
    for device in prefs.devices:
        device.use = True
    scene.cycles.device = "GPU"
    scene.cycles.samples = SAMPLES
    
    target = bpy.data.images.new("light", LIGHT_SIZE, LIGHT_SIZE, float_buffer=True, alpha=False)
    target.colorspace_settings.name = "Non-Color"
    for mat in {slot.material for obj in meshes for slot in obj.material_slots}:
        node = mat.node_tree.nodes.new("ShaderNodeTexImage")
        node.image = target
        node.name = "bake target"
        mat.node_tree.nodes.active = node

    bpy.ops.object.select_all(action="DESELECT")
    for obj in meshes:
        obj.select_set(True)
    bpy.ops.object.bake(type="DIFFUSE", pass_filter={"DIRECT", "INDIRECT"}, uv_layer="Lightmap", margin=BAKE_MARGIN)

    for mat in {slot.material for obj in meshes for slot in obj.material_slots}:
        mat.node_tree.nodes.remove(mat.node_tree.nodes["bake target"])
    return target


def save_light(target):
    pixels = np.empty(LIGHT_SIZE * LIGHT_SIZE * 4, dtype=np.float32)
    target.pixels.foreach_get(pixels)
    rgb = pixels.reshape(-1, 4)[:, :3]
    print(f"baked light: max {rgb.max():.3f}, 99.5th percentile {np.percentile(rgb, 99.5):.3f}")

    out = pixels.reshape(-1, 4).copy()
    out[:, :3] = np.clip(rgb, 0, 1)
    out[:, 3] = 1

    image = bpy.data.images.new("room-light", LIGHT_SIZE, LIGHT_SIZE, alpha=False)
    image.colorspace_settings.name = "Non-Color"
    image.pixels.foreach_set(out.ravel())
    settings = bpy.context.scene.render.image_settings
    settings.file_format = "PNG"
    settings.color_mode = "RGB"
    settings.compression = 100
    image.save_render(os.path.join(OUT_DIR, "room-light.png"))


def export(meshes):
    bpy.ops.object.select_all(action="DESELECT")
    for obj in meshes:
        obj.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=os.path.join(OUT_DIR, "room.glb"),
        export_format="GLB",
        use_selection=True,
        export_texcoords=True,
        export_normals=True,
        export_lights=False,
        export_cameras=False,
        export_yup=True,
    )


bpy.ops.wm.read_factory_settings(use_empty=True)
build()
light()
meshes = [obj for obj in bpy.data.objects if obj.type == "MESH"]
unwrap_light_uvs(meshes)
save_light(bake(meshes))
export(meshes)
