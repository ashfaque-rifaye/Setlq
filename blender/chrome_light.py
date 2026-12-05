# Light-theme chrome renders for the Setlq "Chrome" direction, in Blender Cycles.
#   valley - a field of thin chrome ridges forming a wave valley
#   cube   - a 3x3x3 chrome cube with pieces drifting out
#   knot   - a chrome torus knot
# The camera sees a clean off-white studio; reflections see a graded studio
# with dark bands, so the chrome keeps its contrast on white.
# Run headless:
#   blender.exe -b --factory-startup --python blender/chrome_light.py -- <out_dir> <valley|cube|knot> [W] [H]
import bpy, bmesh, math, random, sys, os
from mathutils import Vector, noise

args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
out_dir = args[0] if args else "."
kind = args[1] if len(args) > 1 else "valley"
W = int(args[2]) if len(args) > 2 else 1920
H = int(args[3]) if len(args) > 3 else 1080
DARK = len(args) > 4 and args[4] == "dark"  # black studio for the dark theme
os.makedirs(out_dir, exist_ok=True)

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = "CYCLES"
prefs = bpy.context.preferences.addons["cycles"].preferences
for backend in ("OPTIX", "CUDA"):
    try:
        prefs.compute_device_type = backend
        prefs.get_devices()
        if any(d.type == backend for d in prefs.devices):
            for d in prefs.devices:
                d.use = d.type == backend
            scene.cycles.device = "GPU"
            break
    except Exception:
        pass
scene.cycles.samples = 160
scene.cycles.use_denoising = True
scene.render.resolution_x, scene.render.resolution_y = W, H
scene.view_settings.view_transform = "Standard"
scene.view_settings.look = "None"
scene.render.image_settings.file_format = "PNG"
PAPER = (0.0, 0.0, 0.0, 1) if DARK else (0.9, 0.9, 0.895, 1)

# --- world: camera rays see paper white, reflections see a graded studio ---
world = bpy.data.worlds.new("studio")
scene.world = world
world.use_nodes = True
nt = world.node_tree
for n in list(nt.nodes):
    nt.nodes.remove(n)
outn = nt.nodes.new("ShaderNodeOutputWorld")
coord = nt.nodes.new("ShaderNodeTexCoord")
sep = nt.nodes.new("ShaderNodeSeparateXYZ")
nt.links.new(coord.outputs["Generated"], sep.inputs[0])
ramp = nt.nodes.new("ShaderNodeValToRGB")
# Generated z for the world runs 0 (down) .. 1 (up); 0.5 is the horizon
cr = ramp.color_ramp
cr.elements[0].position = 0.0
cr.elements[0].color = (0.05, 0.05, 0.055, 1)
cr.elements[1].position = 1.0
cr.elements[1].color = (0.9, 0.9, 0.92, 1)
for pos, col in ((0.42, (0.22, 0.22, 0.23, 1)), (0.49, (0.01, 0.01, 0.012, 1)), (0.52, (0.5, 0.5, 0.52, 1)), (0.58, (0.08, 0.08, 0.085, 1)), (0.63, (2.2, 2.2, 2.25, 1)), (0.68, (0.12, 0.12, 0.13, 1)), (0.8, (0.03, 0.03, 0.035, 1)), (0.88, (1.6, 1.6, 1.65, 1))):
    e = cr.elements.new(pos)
    e.color = col
nt.links.new(sep.outputs["Z"], ramp.inputs["Fac"])
bg_ref = nt.nodes.new("ShaderNodeBackground")
nt.links.new(ramp.outputs["Color"], bg_ref.inputs["Color"])
bg_ref.inputs["Strength"].default_value = 1.1
bg_cam = nt.nodes.new("ShaderNodeBackground")
bg_cam.inputs["Color"].default_value = PAPER
bg_cam.inputs["Strength"].default_value = 1.0
lp = nt.nodes.new("ShaderNodeLightPath")
mix = nt.nodes.new("ShaderNodeMixShader")
nt.links.new(lp.outputs["Is Camera Ray"], mix.inputs["Fac"])
nt.links.new(bg_ref.outputs["Background"], mix.inputs[1])
nt.links.new(bg_cam.outputs["Background"], mix.inputs[2])
nt.links.new(mix.outputs["Shader"], outn.inputs["Surface"])


def chrome(name, rough=0.1, tint=(0.92, 0.92, 0.94)):
    m = bpy.data.materials.new(name)
    p = m.node_tree.nodes["Principled BSDF"]
    p.inputs["Base Color"].default_value = (*tint, 1)
    p.inputs["Metallic"].default_value = 1.0
    p.inputs["Roughness"].default_value = rough
    return m


def floor(z=0.0, size=200):
    """White shadow-catching floor that blends into the paper background."""
    bpy.ops.mesh.primitive_plane_add(size=size, location=(0, 0, z))
    f = bpy.context.active_object
    f.is_shadow_catcher = True
    return f


def area(loc, target, energy, size, color=(1, 1, 1)):
    bpy.ops.object.light_add(type="AREA", location=loc)
    L = bpy.context.active_object
    L.data.energy = energy
    L.data.size = size
    L.data.color = color
    d = Vector(target) - Vector(loc)
    L.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()
    return L


def camera(loc, target, lens=35, dof=None):
    bpy.ops.object.camera_add(location=loc)
    c = bpy.context.active_object
    d = Vector(target) - Vector(loc)
    c.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()
    c.data.lens = lens
    if dof:
        c.data.dof.use_dof = True
        c.data.dof.focus_distance = dof[0]
        c.data.dof.aperture_fstop = dof[1]
    scene.camera = c
    return c


if kind == "valley":
    # Ridges run across the frame; each one is a chrome wire following the terrain.
    cu = bpy.data.curves.new("ridges", "CURVE")
    cu.dimensions = "3D"
    cu.bevel_depth = 0.034
    cu.bevel_resolution = 3
    ROWS, PTS = 100, 360
    for r in range(ROWS):
        y = 1.0 + r * 0.45
        sp = cu.splines.new("POLY")
        sp.points.add(PTS - 1)
        for i in range(PTS):
            x = -26 + 52 * i / (PTS - 1)
            # valley walls rise away from the centre, with layered waves
            wall = 0.018 * (abs(x) ** 2.05) * (0.6 + 0.4 * math.sin(y * 0.08))
            wave = 1.3 * noise.noise(Vector((x * 0.11, y * 0.09, 0.3))) + 0.45 * noise.noise(Vector((x * 0.35, y * 0.3, 1.7)))
            z = wall + wave - 0.6
            sp.points[i].co = (x, y, z, 1)
    ob = bpy.data.objects.new("ridges", cu)
    scene.collection.objects.link(ob)
    ob.data.materials.append(chrome("chrome", 0.08))
    area((-8, -4, 14), (0, 18, 0), 2500, 14)
    area((10, 30, 10), (0, 15, 0), 1800, 18, (0.95, 0.96, 1.0))
    camera((0, -7.5, 3.2), (0, 26, 1.2), lens=26, dof=(22, 5.6))

elif kind == "cube":
    floor(0.0)
    rnd = random.Random(7)
    S, G = 0.92, 0.06
    mats = [chrome("chrome", 0.06), chrome("satin", 0.32, (0.86, 0.86, 0.88))]
    root = bpy.data.objects.new("cube", None)
    scene.collection.objects.link(root)
    for ix in (-1, 0, 1):
        for iy in (-1, 0, 1):
            for iz in (-1, 0, 1):
                c = Vector((ix, iy, iz)) * (S + G)
                fly = rnd.random() < 0.22 and (ix, iy, iz) != (0, 0, 0)
                if fly:
                    c = c + c.normalized() * rnd.uniform(0.8, 2.2) + Vector((0, 0, rnd.uniform(0.2, 1.2)))
                bpy.ops.mesh.primitive_cube_add(size=S, location=c)
                o = bpy.context.active_object
                b = o.modifiers.new("bevel", "BEVEL")
                b.width = 0.07
                b.segments = 5
                bpy.ops.object.shade_smooth()
                if fly:
                    o.rotation_euler = (rnd.uniform(-.6, .6), rnd.uniform(-.6, .6), rnd.uniform(-.6, .6))
                o.data.materials.append(mats[0] if rnd.random() < 0.75 else mats[1])
                o.parent = root
    root.location = (0, 0, 1.55)
    root.rotation_euler = (math.radians(8), 0, math.radians(38))
    area((-5, -4, 8), (0, 0, 1.5), 900, 5)
    area((6, -2, 3), (0, 0, 1.5), 500, 3, (0.95, 0.97, 1.0))
    area((0, 6, 6), (0, 0, 1.5), 600, 6)
    # dark cards behind the camera give the front faces something to reflect
    for loc, size in (((11, -14, 2.2), 7), ((-6, -12, 1.0), 5)):
        bpy.ops.mesh.primitive_plane_add(size=size, location=loc)
        card = bpy.context.active_object
        d = Vector((0, 0, 1.5)) - Vector(loc)
        card.rotation_euler = d.to_track_quat("Z", "Y").to_euler()
        km = bpy.data.materials.new("card")
        km.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.01, 0.01, 0.012, 1)
        km.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 1.0
        card.data.materials.append(km)
        card.visible_camera = False
        card.visible_shadow = False
    camera((6.6, -8.4, 5.2), (0, 0, 1.25), lens=46, dof=(11.5, 8))

else:  # knot
    floor(-2.6)
    cu = bpy.data.curves.new("knot", "CURVE")
    cu.dimensions = "3D"
    cu.bevel_depth = 0.34
    cu.bevel_resolution = 10
    sp = cu.splines.new("POLY")
    N = 900
    sp.points.add(N - 1)
    p, q = 2, 3
    for i in range(N):
        t = 2 * math.pi * i / N
        r = 1.6 + 0.65 * math.cos(q * t)
        sp.points[i].co = (r * math.cos(p * t), r * math.sin(p * t), 0.75 * math.sin(q * t), 1)
    sp.use_cyclic_u = True
    ob = bpy.data.objects.new("knot", cu)
    scene.collection.objects.link(ob)
    ob.data.materials.append(chrome("chrome", 0.07))
    ob.rotation_euler = (math.radians(62), math.radians(8), math.radians(20))
    area((-5, -5, 7), (0, 0, 0), 900, 5)
    area((6, 2, 4), (0, 0, 0), 500, 4, (0.95, 0.97, 1.0))
    camera((0, -9.5, 2.2), (0, 0, -0.1), lens=55, dof=(9.5, 8))

scene.render.filepath = os.path.join(out_dir, f"chrome-{'dark' if DARK else 'light'}-{kind}.png")
bpy.ops.render.render(write_still=True)
print("WROTE", scene.render.filepath)
