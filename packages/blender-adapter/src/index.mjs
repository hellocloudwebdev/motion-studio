import { spawn } from 'node:child_process';
import { lstat, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { resolveMediaExecutable } from '../../ffmpeg/src/resolve.mjs';
import { resolveBlenderCommand } from '../../../scripts/software-detect.mjs';
import {
  BLENDER_MATERIAL_PRESETS,
  CYCLES_PROFILES,
  GEOMETRY_NODE_RECIPES,
  RECIPE_IMPLEMENTATION_KIND,
  RECIPE_IMPLEMENTATION_MAP,
  parseBlenderRenderLogLine,
  resolveMaterialPreset,
  validateCyclesSettings,
  validateGeometryNodesRecipe
} from './advanced.mjs';
export {
  BLENDER_MATERIAL_PRESETS,
  CYCLES_PROFILES,
  GEOMETRY_NODE_RECIPES,
  RECIPE_IMPLEMENTATION_KIND,
  RECIPE_IMPLEMENTATION_MAP,
  parseBlenderRenderLogLine,
  resolveMaterialPreset,
  validateCyclesSettings,
  validateGeometryNodesRecipe
};

const OBJECTS = new Set(['cube', 'uv_sphere', 'ico_sphere', 'cylinder', 'cone', 'torus']);
const IMPORT_EXTENSIONS = new Set(['.glb', '.gltf', '.obj']);
const LIGHT_TYPES = new Set(['area', 'point', 'sun']);
const LIGHT_FIELDS = new Set(['type', 'location', 'energy', 'color', 'size']);
const CAMERA_FIELDS = new Set(['location', 'lens', 'rotation', 'keyframes']);
const CAMERA_KEYFRAME_FIELDS = new Set(['frame', 'location', 'rotation']);
const MATERIAL_FIELDS = new Set(['metallic', 'roughness', 'emission']);
const MATERIAL_RANGES = { metallic: [0, 1], roughness: [0, 1], emission: [0, 10] };
const CONTENT_FIELDS = new Set(['primitive', 'object', 'color', 'transform', 'keyframes', 'material', 'materialPreset', 'geometryNodes', 'particles', 'physics']);
const PHYSICS_FIELDS = new Set(['collisionPlane', 'rigidBody', 'gravity']);
const RIGID_BODY_FIELDS = new Set(['type', 'mass', 'friction', 'restitution']);
// Bounded particle workflow: emit-only Newton particles from the object's
// volume, rendered as instanced emissive spheres. Deterministic via seed;
// no collisions/dynamics/baking.
const PARTICLE_FIELDS = new Set(['count', 'seed', 'size', 'color', 'speed']);
const PARTICLE_DEFAULTS = { seed: 1, size: 0.02, color: '#72F2C2', speed: 1 };
const MAX_PARTICLES = 5000;
const KEYFRAME_FIELDS = new Set(['frame', 'location', 'rotation', 'scale']);
const MAX_LIGHTS = 8;
const MAX_LIGHT_ENERGY = 100000;
const MAX_LIGHT_SIZE = 100;
const PYTHON_DRIVER = String.raw`import bpy, json, os, re, sys
import mathutils

def args_after_separator():
    args = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    return dict(zip(args[::2], args[1::2]))

def hex_rgba(value):
    if not isinstance(value, str) or not re.fullmatch(r'#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?', value):
        raise ValueError('Material colors must be #RRGGBB or #RRGGBBAA hex values')
    raw = [int(value[i:i+2], 16) / 255.0 for i in range(1, len(value), 2)]
    if len(raw) == 3: raw.append(1.0)
    return tuple(raw)

def aim_at(obj, target):
    direction = mathutils.Vector(target) - obj.location
    if direction.length > 0:
        obj.rotation_euler = direction.to_track_quat('-Z', 'Y').to_euler()

def apply_rotation(obj, rotation):
    # glTF imports carry rotation_mode QUATERNION, where rotation_euler is an
    # inert channel Blender never evaluates; drive the channel the object
    # actually renders with, converting the contract's Euler triple.
    if obj.rotation_mode == 'QUATERNION':
        obj.rotation_quaternion = mathutils.Euler(rotation, 'XYZ').to_quaternion()
        return 'rotation_quaternion'
    obj.rotation_euler = rotation
    return 'rotation_euler'

def apply_material_params(bsdf, item_id, params):
    for key, input_name in (('metallic', 'Metallic'), ('roughness', 'Roughness')):
        if key in params:
            socket = bsdf.inputs.get(input_name)
            if socket is None:
                raise ValueError('Blender Principled BSDF has no ' + input_name + ' input; cannot apply material.' + key + ' on ' + item_id)
            socket.default_value = float(params[key])
    if params.get('emission', 0) > 0:
        strength = bsdf.inputs.get('Emission Strength'); color_socket = bsdf.inputs.get('Emission Color')
        if strength is None or color_socket is None:
            raise ValueError('Blender Principled BSDF has no emission inputs; cannot apply material.emission on ' + item_id)
        strength.default_value = float(params['emission']); color_socket.default_value = bsdf.inputs['Base Color'].default_value

def material(name, color, params=None):
    mat = bpy.data.materials.new(name=name)
    mat.diffuse_color = hex_rgba(color)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get('Principled BSDF') if mat.node_tree else None
    if bsdf:
        bsdf.inputs['Base Color'].default_value = mat.diffuse_color
        if params: apply_material_params(bsdf, name, params)
    elif params:
        raise ValueError('Blender material has no Principled BSDF node; cannot apply material parameters on ' + name)
    return mat

def keyframe_object(obj, keyframes):
    for keyframe in keyframes:
        frame = keyframe['frame']
        for prop in ('location', 'rotation', 'scale'):
            if prop not in keyframe:
                continue
            if prop == 'rotation':
                obj.keyframe_insert(data_path=apply_rotation(obj, keyframe['rotation']), frame=frame)
            else:
                setattr(obj, prop, keyframe[prop])
                obj.keyframe_insert(data_path=prop, frame=frame)

def make_object(item):
    kind = item['primitive']
    collection = {
        'cube': lambda: bpy.ops.mesh.primitive_cube_add(size=2),
        'uv_sphere': lambda: bpy.ops.mesh.primitive_uv_sphere_add(segments=32, ring_count=16),
        'ico_sphere': lambda: bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=3),
        'cylinder': lambda: bpy.ops.mesh.primitive_cylinder_add(vertices=32),
        'cone': lambda: bpy.ops.mesh.primitive_cone_add(vertices=32),
        'torus': lambda: bpy.ops.mesh.primitive_torus_add(major_segments=48, minor_segments=12)
    }
    collection[kind]()
    obj = bpy.context.object
    obj.name = item['id']
    transform = item.get('transform', {})
    obj.location = transform.get('location', (0, 0, 0))
    obj.rotation_euler = transform.get('rotation', (0, 0, 0))
    obj.scale = transform.get('scale', (1, 1, 1))
    obj.data.materials.append(material(item['id'] + '-material', item.get('color', '#72F2C2'), item.get('material')))
    keyframe_object(obj, item.get('keyframes', []))
    make_particles(item, obj)
    make_physics(item, obj)
    make_geometry_nodes(item, obj)
    return obj

def _new_geonodes_modifier(obj, group_name):
    tree = bpy.data.node_groups.new(name=group_name, type='GeometryNodeTree')
    tree.interface.new_socket(name='Geometry', in_out='INPUT', socket_type='NodeSocketGeometry')
    tree.interface.new_socket(name='Geometry', in_out='OUTPUT', socket_type='NodeSocketGeometry')
    mod = obj.modifiers.new(name=group_name, type='NODES')
    mod.node_group = tree
    g_in = tree.nodes.new('NodeGroupInput')
    g_out = tree.nodes.new('NodeGroupOutput')
    return tree, g_in, g_out

def make_geometry_nodes(item, obj):
    gn = item.get('geometryNodes')
    if not gn:
        return None
    recipe = gn.get('recipe')
    group_name = 'MotionStudioGN_' + item['id'] + '_' + recipe
    tree, g_in, g_out = _new_geonodes_modifier(obj, group_name)
    links = tree.links
    if recipe == 'smooth-subdiv':
        sub = tree.nodes.new('GeometryNodeSubdivisionSurface')
        sub.inputs['Level'].default_value = int(gn.get('levels', 2))
        links.new(g_in.outputs['Geometry'], sub.inputs['Mesh'])
        links.new(sub.outputs['Mesh'], g_out.inputs['Geometry'])
    elif recipe == 'bevel-extrude':
        if hasattr(bpy.types, 'GeometryNodeMeshBevel'):
            bevel = tree.nodes.new('GeometryNodeMeshBevel')
            bevel.inputs['Offset'].default_value = float(gn.get('width', 0.08))
            bevel.inputs['Segments'].default_value = int(gn.get('segments', 3))
            links.new(g_in.outputs['Geometry'], bevel.inputs['Mesh'])
            links.new(bevel.outputs['Mesh'], g_out.inputs['Geometry'])
        else:
            raise RuntimeError('Blender build does not ship GeometryNodeMeshBevel; refusing silent fallback to legacy modifier.')
    elif recipe == 'scatter-grid':
        cx = int(gn.get('countX', 3)); cy = int(gn.get('countY', 3)); sp = float(gn.get('spacing', 2.2))
        grid = tree.nodes.new('GeometryNodeMeshGrid')
        grid.inputs['Size X'].default_value = max(0.0, (cx - 1) * sp)
        grid.inputs['Size Y'].default_value = max(0.0, (cy - 1) * sp)
        grid.inputs['Vertices X'].default_value = max(1, cx)
        grid.inputs['Vertices Y'].default_value = max(1, cy)
        inst = tree.nodes.new('GeometryNodeInstanceOnPoints')
        realize = tree.nodes.new('GeometryNodeRealizeInstances')
        links.new(grid.outputs['Mesh'], inst.inputs['Points'])
        links.new(g_in.outputs['Geometry'], inst.inputs['Instance'])
        links.new(inst.outputs['Instances'], realize.inputs['Geometry'])
        links.new(realize.outputs['Geometry'], g_out.inputs['Geometry'])
    elif recipe == 'radial-array':
        count = int(gn.get('count', 8)); radius = float(gn.get('radius', 3.0))
        circle = tree.nodes.new('GeometryNodeCurvePrimitiveCircle')
        circle.inputs['Resolution'].default_value = max(3, count)
        circle.inputs['Radius'].default_value = radius
        inst = tree.nodes.new('GeometryNodeInstanceOnPoints')
        realize = tree.nodes.new('GeometryNodeRealizeInstances')
        links.new(circle.outputs['Curve'], inst.inputs['Points'])
        links.new(g_in.outputs['Geometry'], inst.inputs['Instance'])
        links.new(inst.outputs['Instances'], realize.inputs['Geometry'])
        links.new(realize.outputs['Geometry'], g_out.inputs['Geometry'])
    return gn

def make_physics(item, obj):
    physics = item.get('physics')
    if not physics:
        return None
    scene = bpy.context.scene
    if 'gravity' in physics:
        scene.gravity = (0.0, 0.0, float(physics['gravity']))
    rb = physics.get('rigidBody')
    if rb:
        bpy.ops.object.select_all(action='DESELECT')
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        bpy.ops.rigidbody.object_add(type=rb.get('type', 'ACTIVE'))
        if obj.rigid_body:
            obj.rigid_body.mass = float(rb.get('mass', 1.0))
            obj.rigid_body.friction = float(rb.get('friction', 0.5))
            obj.rigid_body.restitution = float(rb.get('restitution', 0.2))
    return physics

def make_particles(item, emitter):
    # Bounded particle workflow: emit-only Newton particles from the emitter
    # volume, rendered as instanced emissive spheres, deterministic via seed.
    particles = item.get('particles')
    if not particles:
        return None
    modifier = emitter.modifiers.new(name='MotionStudioParticles', type='PARTICLE_SYSTEM')
    # Blender 5.x removed the ParticleSystemModifier.settings shortcut; the
    # settings live on the modifier's particle_system, and so does seed.
    settings = modifier.particle_system.settings
    modifier.particle_system.seed = int(particles['seed'])
    settings.count = int(particles['count'])
    settings.frame_start = 0
    settings.frame_end = max(1, spec['durationFrames'] - 1)
    settings.lifetime = spec['durationFrames']
    settings.particle_size = 1.0
    settings.emit_from = 'VOLUME'
    settings.normal_factor = float(particles['speed'])
    settings.factor_random = min(0.5, float(particles['speed']) * 0.25)
    instance = bpy.data.objects.new(item['id'] + '-particle-instance', None)
    instance.empty_display_size = 0.001
    bpy.context.scene.collection.objects.link(instance)
    mesh = bpy.data.meshes.new(item['id'] + '-particle-mesh')
    mesh_obj = bpy.data.objects.new(item['id'] + '-particle-mesh-object', mesh)
    bpy.context.scene.collection.objects.link(mesh_obj)
    import bmesh
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=1, radius=float(particles['size']))
    bm.to_mesh(mesh)
    bm.free()
    mesh_obj.data.materials.append(material(item['id'] + '-particle-material', particles['color'], {'emission': 1}))
    settings.instance_object = mesh_obj
    settings.render_type = 'OBJECT'
    return modifier

def import_asset(item):
    asset = item['asset']
    known = set(bpy.data.objects)
    if asset['format'] == 'obj':
        if hasattr(bpy.ops.import_scene, 'obj'):
            bpy.ops.import_scene.obj(filepath=asset['path'])
        elif hasattr(bpy.ops.wm, 'obj_import'):
            bpy.ops.wm.obj_import(filepath=asset['path'])
        else:
            raise ValueError('Blender build ships no OBJ importer; cannot import ' + asset['path'])
    elif hasattr(bpy.ops.import_scene, 'gltf'):
        bpy.ops.import_scene.gltf(filepath=asset['path'])
    else:
        raise ValueError('Blender build ships no glTF importer; cannot import ' + asset['path'])
    imported = [obj for obj in bpy.data.objects if obj not in known]
    roots = [obj for obj in imported if obj.parent is None or obj.parent in known]
    if not roots:
        raise ValueError('Imported asset produced no root objects: ' + asset['path'])
    target = roots[0]
    if len(roots) > 1:
        empty = bpy.data.objects.new(item['id'], None)
        bpy.context.scene.collection.objects.link(empty)
        for root in roots: root.parent = empty
        target = empty
    transform = item.get('transform', {})
    target.location = transform.get('location', (0, 0, 0))
    apply_rotation(target, transform.get('rotation', (0, 0, 0)))
    target.scale = transform.get('scale', (1, 1, 1))
    keyframe_object(target, item.get('keyframes', []))
    if 'color' in item:
        override = material(item['id'] + '-override-material', item['color'])
        for obj in imported:
            if obj.type == 'MESH':
                for index in range(len(obj.material_slots)):
                    obj.material_slots[index].material = override
    return target

def make_light(index, item):
    kind = item['type']
    data = bpy.data.lights.new(name='Motion Studio Light ' + str(index), type=kind.upper())
    data.energy = item['energy']
    if kind == 'area':
        data.shape = 'DISK'; data.size = item.get('size', 5)
    elif kind == 'point':
        data.shadow_soft_size = item.get('size', 1)
    if 'color' in item: data.color = hex_rgba(item['color'])[:3]
    obj = bpy.data.objects.new(data.name, data)
    bpy.context.scene.collection.objects.link(obj)
    obj.location = item['location']
    aim_at(obj, (0, 0, 0))
    return obj

options = args_after_separator()
with open(options['--spec'], 'r', encoding='utf-8') as handle: spec = json.load(handle)
for obj in list(bpy.data.objects): bpy.data.objects.remove(obj, do_unlink=True)
scene = bpy.context.scene
available_engines = {item.identifier for item in bpy.types.RenderSettings.bl_rna.properties['engine'].enum_items}
render_engine = 'BLENDER_EEVEE_NEXT' if 'BLENDER_EEVEE_NEXT' in available_engines else 'BLENDER_EEVEE'
requested_renderer = spec.get('renderer') or 'eevee'
engine_fallback_used = False
if requested_renderer == 'cycles':
    # Cycles registers through its add-on, so it is absent from the static RNA
    # enum; assigning it is the only reliable capability check (TypeError when
    # the add-on is disabled). Fail closed unless allowEngineFallback is True.
    try:
        scene.render.engine = 'CYCLES'
        render_engine = 'CYCLES'
    except TypeError as exc:
        if spec.get('allowEngineFallback') is True:
            engine_fallback_used = True
        else:
            raise RuntimeError('Requested renderer CYCLES is unavailable in this Blender build; refusing silent fallback to EEVEE. Original error: ' + str(exc))
scene.render.engine = render_engine
quality = spec.get('quality') or {}
cycles_cfg = spec.get('cycles') or {}
samples = cycles_cfg.get('samples') if render_engine == 'CYCLES' and cycles_cfg.get('samples') else quality.get('samples')
if isinstance(samples, int) and samples > 0:
    if render_engine == 'CYCLES':
        try: scene.cycles.samples = samples
        except Exception: pass
        try: scene.cycles.use_adaptive_sampling = bool(cycles_cfg.get('adaptiveSampling', True))
        except Exception: pass
        try: scene.cycles.use_denoising = bool(cycles_cfg.get('denoising', True))
        except Exception: pass
        try: scene.cycles.max_bounces = int(cycles_cfg.get('maxBounces', 6))
        except Exception: pass
        try: scene.cycles.device = str(cycles_cfg.get('device', 'CPU'))
        except Exception: pass
    else:
        try: scene.eevee.taa_render_samples = samples
        except Exception: pass
scene.render.resolution_x = spec['width']; scene.render.resolution_y = spec['height']; scene.render.resolution_percentage = 100
scene.render.fps = spec['fpsNumerator']; scene.render.fps_base = spec['fpsDenominator']
scene.render.image_settings.file_format = 'PNG'; scene.render.image_settings.color_mode = 'RGBA' if spec['alpha'] else 'RGB'; scene.render.film_transparent = spec['alpha']
scene.render.image_settings.color_depth = '8'; scene.render.use_file_extension = True
scene.view_settings.view_transform = 'Standard'; scene.display.shading.light = 'STUDIO'
scene.frame_start = 0; scene.frame_end = spec['durationFrames'] - 1
world = scene.world or bpy.data.worlds.new('Motion Studio World'); scene.world = world; world.color = (0.015, 0.02, 0.04)
camera_config = spec.get('camera', {})
camera_data = bpy.data.cameras.new('Motion Studio Camera'); camera = bpy.data.objects.new('Motion Studio Camera', camera_data); scene.collection.objects.link(camera)
camera.location = camera_config.get('location', (0, -9, 2)); camera_data.lens = camera_config.get('lens', 50); scene.camera = camera
if 'rotation' in camera_config: camera.rotation_euler = camera_config['rotation']
else: aim_at(camera, (0, 0, 0))
camera_keyframes = camera_config.get('keyframes', [])
if camera_keyframes:
    # Hold the declared base pose until the first keyframe so interpolation is
    # deterministic instead of jumping to the first key value on frame 0.
    if all(keyframe['frame'] != 0 for keyframe in camera_keyframes):
        camera.keyframe_insert(data_path='location', frame=0)
        camera.keyframe_insert(data_path='rotation_euler', frame=0)
    for keyframe in camera_keyframes:
        frame = keyframe['frame']
        if 'location' in keyframe:
            camera.location = keyframe['location']
            camera.keyframe_insert(data_path='location', frame=frame)
            if 'rotation' not in keyframe:
                aim_at(camera, (0, 0, 0))
                camera.keyframe_insert(data_path='rotation_euler', frame=frame)
        if 'rotation' in keyframe:
            camera.rotation_euler = keyframe['rotation']
            camera.keyframe_insert(data_path='rotation_euler', frame=frame)
lighting = spec.get('lighting') or {}
if lighting.get('lights'):
    for index, item in enumerate(lighting['lights']): make_light(index + 1, item)
else:
    for name, location, energy, size in [('Key', (4, -5, 6), 1200, 5), ('Fill', (-4, -2, 3), 500, 4)]:
        data = bpy.data.lights.new(name=name, type='AREA'); data.energy = energy; data.shape = 'DISK'; data.size = size
        obj = bpy.data.objects.new(name, data); scene.collection.objects.link(obj); obj.location = location
        aim_at(obj, (0, 0, 0))
for item in spec['objects']:
    import_asset(item) if 'asset' in item else make_object(item)
physics_planes = [item.get('physics', {}).get('collisionPlane') for item in spec['objects'] if item.get('physics') and item['physics'].get('collisionPlane') is not None]
if physics_planes:
    plane_z = float(physics_planes[0])
    bpy.ops.mesh.primitive_plane_add(size=20.0, location=(0.0, 0.0, plane_z))
    floor = bpy.context.object
    floor.name = 'MotionStudioCollisionFloor'
    floor.modifiers.new(name='MotionStudioCollision', type='COLLISION')
    if any(item.get('physics', {}).get('rigidBody') for item in spec['objects']):
        bpy.ops.rigidbody.object_add(type='PASSIVE')
physics_bake_status = 'none'
if any(item.get('physics') for item in spec['objects']):
    scene.frame_set(scene.frame_start)
    try:
        if scene.rigidbody_world and scene.rigidbody_world.point_cache:
            scene.rigidbody_world.point_cache.frame_start = scene.frame_start
            scene.rigidbody_world.point_cache.frame_end = scene.frame_end
        bpy.ops.ptcache.bake_all(bake=True)
        physics_bake_status = 'baked'
    except Exception as exc:
        raise RuntimeError('Blender physics cache bake failed: ' + str(exc))
os.makedirs(spec['outputDirectory'], exist_ok=True)
single_frame = spec.get('singleFrame')
requested_frames = spec.get('frames')
if requested_frames is not None:
    frame_list = [int(f) for f in requested_frames]
elif single_frame is not None:
    frame_list = [int(single_frame)]
else:
    frame_list = list(range(scene.frame_start, scene.frame_end + 1))
# Fault injection hook (MOTION_STUDIO_SKIP_FRAME / _SKIP_MODE) exists only so
# tests can simulate failed frames and exercise the recovery pass; production
# environments never set these variables.
skip_frame = os.environ.get('MOTION_STUDIO_SKIP_FRAME')
skip_mode = os.environ.get('MOTION_STUDIO_SKIP_MODE', 'once')
fault_marker = os.path.join(spec['outputDirectory'], 'fault-pass-marker')
for frame in frame_list:
    scene.frame_set(frame)
    if skip_frame is not None and str(frame) == skip_frame.strip() and (skip_mode == 'always' or not os.path.exists(fault_marker)):
        open(fault_marker, 'w').close()
        continue
    scene.render.filepath = os.path.join(spec['outputDirectory'], 'frame_' + str(frame).zfill(4))
    bpy.ops.render.render(write_still=True)
with open(spec['metadataPath'], 'w', encoding='utf-8') as handle:
    json.dump({'width': spec['width'], 'height': spec['height'], 'fpsNumerator': spec['fpsNumerator'], 'fpsDenominator': spec['fpsDenominator'], 'durationFrames': spec['durationFrames'], 'alpha': spec['alpha'], 'quality': spec.get('quality') or {}, 'requestedRenderer': requested_renderer, 'renderer': render_engine, 'engineFallbackUsed': engine_fallback_used, 'physicsBakeStatus': physics_bake_status, 'geometryRecipeImplementation': 'geometry-nodes', 'particleObjects': [item['id'] for item in spec['objects'] if item.get('particles')], 'physicsObjects': [item['id'] for item in spec['objects'] if item.get('physics')], 'blenderVersion': bpy.app.version_string}, handle, indent=2)
`;

function safeProjectId(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(value)) throw new Error('Project id must contain only letters, numbers, underscores or hyphens.');
  return value;
}
function validateVector(value, label, defaults) {
  const vector = value ?? defaults;
  if (!Array.isArray(vector) || vector.length !== 3 || vector.some(part => !Number.isFinite(part))) throw new Error(label + ' must have three finite numeric values.');
  return vector;
}
function rejectIfMalformed(value, label) {
  if (value !== undefined && value !== null && (typeof value !== 'object' || Array.isArray(value))) throw new Error(label + ' must be an object when provided.');
}
function validateHexColor(value, label) {
  if (typeof value !== 'string' || !/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(value)) throw new Error(label + ' must be a #RRGGBB or #RRGGBBAA hex value.');
  return value;
}
function validatedTransform(transform, label) {
  return {
    location: validateVector(transform.location, label + ' location', [0, 0, 0]),
    rotation: validateVector(transform.rotation, label + ' rotation', [0, 0, 0]),
    scale: validateVector(transform.scale, label + ' scale', [1, 1, 1])
  };
}
function validateKeyframes(keyframes, label, durationFrames, allowedFields) {
  if (keyframes === undefined) return [];
  if (!Array.isArray(keyframes)) throw new Error(label + ' must be an array.');
  return keyframes.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(label + ' entry ' + index + ' must be an object.');
    const unknown = Object.keys(item).filter(key => !allowedFields.has(key));
    if (unknown.length) throw new Error(label + ' entry ' + index + ' declares unsupported fields: ' + unknown.join(', ') + '.');
    if (!Number.isInteger(item.frame) || item.frame < 0 || item.frame >= durationFrames) throw new Error(label + ' entry ' + index + ' must fall inside the scene frame range (0-' + (durationFrames - 1) + ').');
    const key = { frame: item.frame };
    for (const prop of allowedFields) if (prop !== 'frame' && item[prop] !== undefined) key[prop] = validateVector(item[prop], label + ' entry ' + index + ' ' + prop, [0, 0, 0]);
    return key;
  });
}
function validateCamera(camera, durationFrames) {
  if (camera === undefined || camera === null) return { location: [0, -9, 2], lens: 50 };
  rejectIfMalformed(camera, 'Scene camera');
  const unknown = Object.keys(camera).filter(key => !CAMERA_FIELDS.has(key));
  if (unknown.length) {
    if (unknown.includes('fov')) throw new Error('Blender camera contract does not support fov; declare lens (millimetres) instead.');
    throw new Error('Scene camera declares unsupported fields: ' + unknown.join(', ') + '. Supported fields: ' + [...CAMERA_FIELDS].join(', ') + '.');
  }
  const cameraSpec = {
    location: validateVector(camera.location, 'Camera location', [0, -9, 2]),
    lens: Number.isFinite(camera.lens) && camera.lens > 0 ? camera.lens : 50
  };
  if (camera.rotation !== undefined) cameraSpec.rotation = validateVector(camera.rotation, 'Camera rotation', [0, 0, 0]);
  if (camera.keyframes !== undefined) {
    cameraSpec.keyframes = validateKeyframes(camera.keyframes, 'Camera keyframes', durationFrames, CAMERA_KEYFRAME_FIELDS);
    cameraSpec.keyframes.forEach((key, index) => {
      if (key.location === undefined && key.rotation === undefined) throw new Error('Camera keyframe ' + index + ' must declare location or rotation.');
    });
  }
  return cameraSpec;
}
function validateLighting(lighting) {
  if (lighting === undefined || lighting === null) return null;
  rejectIfMalformed(lighting, 'Scene lighting');
  const unknown = Object.keys(lighting).filter(key => key !== 'lights');
  if (unknown.length) throw new Error('Scene lighting declares unsupported fields: ' + unknown.join(', ') + '. Supported fields: lights.');
  if (!Array.isArray(lighting.lights) || lighting.lights.length === 0) throw new Error('Scene lighting.lights must be a non-empty array of light definitions.');
  if (lighting.lights.length > MAX_LIGHTS) throw new Error('Scene lighting supports at most ' + MAX_LIGHTS + ' lights per scene; received ' + lighting.lights.length + '.');
  return { lights: lighting.lights.map((item, index) => {
    const ordinal = index + 1;
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Light ' + ordinal + ' must be an object.');
    const lightUnknown = Object.keys(item).filter(key => !LIGHT_FIELDS.has(key));
    if (lightUnknown.length) throw new Error('Light ' + ordinal + ' declares unsupported fields: ' + lightUnknown.join(', ') + '. Supported fields: type, location, energy, color, size.');
    if (!LIGHT_TYPES.has(item.type)) throw new Error('Light ' + ordinal + ' has unsupported type ' + JSON.stringify(item.type) + '. Supported types: area, point, sun.');
    if (!Number.isFinite(item.energy) || item.energy <= 0 || item.energy > MAX_LIGHT_ENERGY) throw new Error('Light ' + ordinal + ' energy must be a finite number between 0 and ' + MAX_LIGHT_ENERGY + ' watts.');
    if (item.size !== undefined && item.type === 'sun') throw new Error('Light ' + ordinal + ' is a sun light; size is unsupported because sun direction comes from its location relative to the origin.');
    const light = {
      id: 'light-' + ordinal, type: item.type,
      location: validateVector(item.location, 'Light ' + ordinal + ' location'),
      energy: item.energy
    };
    if (item.color !== undefined) light.color = validateHexColor(item.color, 'Light ' + ordinal + ' color');
    if (item.size !== undefined) {
      if (!Number.isFinite(item.size) || item.size <= 0 || item.size > MAX_LIGHT_SIZE) throw new Error('Light ' + ordinal + ' size must be a finite number between 0 and ' + MAX_LIGHT_SIZE + '.');
      light.size = item.size;
    }
    return light;
  }) };
}
function validateMaterial(material, label) {
  if (material === undefined || material === null) return null;
  rejectIfMalformed(material, label);
  const unknown = Object.keys(material).filter(key => !MATERIAL_FIELDS.has(key));
  if (unknown.length) throw new Error(label + ' declares unsupported fields: ' + unknown.join(', ') + '. Supported fields: metallic, roughness, emission.');
  const validated = {};
  for (const [key, [min, max]] of Object.entries(MATERIAL_RANGES)) {
    const value = material[key];
    if (value === undefined) continue;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw new Error(label + '.' + key + ' must be a finite number between ' + min + ' and ' + max + '.');
    validated[key] = value;
  }
  return Object.keys(validated).length ? validated : null;
}
// Bounded particle validation: emit-only Newton particles from the object
// volume, rendered as instanced emissive spheres, deterministic via seed.
function validateParticles(particles, label) {
  if (!particles || typeof particles !== 'object' || Array.isArray(particles)) throw new Error(label + ' content.particles must be an object when provided.');
  const unknown = Object.keys(particles).filter(field => !PARTICLE_FIELDS.has(field));
  if (unknown.length) throw new Error(label + ' content.particles declares unsupported fields: ' + unknown.join(', ') + '. Supported: ' + [...PARTICLE_FIELDS].join(', ') + '.');
  const count = particles.count;
  if (!Number.isInteger(count) || count < 1 || count > MAX_PARTICLES) throw new Error(label + ' content.particles.count must be an integer between 1 and ' + MAX_PARTICLES + '.');
  const seed = particles.seed ?? PARTICLE_DEFAULTS.seed;
  if (!Number.isInteger(seed) || seed < 0 || seed > 999999) throw new Error(label + ' content.particles.seed must be an integer between 0 and 999999.');
  const size = particles.size ?? PARTICLE_DEFAULTS.size;
  if (!Number.isFinite(size) || size <= 0 || size > 1) throw new Error(label + ' content.particles.size must be a positive finite number up to 1.');
  const speed = particles.speed ?? PARTICLE_DEFAULTS.speed;
  if (!Number.isFinite(speed) || speed < 0 || speed > 5) throw new Error(label + ' content.particles.speed must be a finite number between 0 and 5.');
  const color = particles.color ?? PARTICLE_DEFAULTS.color;
  validateHexColor(color, label + ' content.particles.color');
  return { count, seed, size, color, speed };
}

function validatePhysics(physics, label) {
  if (!physics || typeof physics !== 'object' || Array.isArray(physics)) throw new Error(label + ' content.physics must be an object when provided.');
  const unknown = Object.keys(physics).filter(field => !PHYSICS_FIELDS.has(field));
  if (unknown.length) throw new Error(label + ' content.physics declares unsupported fields: ' + unknown.join(', ') + '. Supported: ' + [...PHYSICS_FIELDS].join(', ') + '.');
  const out = {};
  if (physics.gravity !== undefined) {
    if (!Number.isFinite(physics.gravity) || physics.gravity < -50 || physics.gravity > 50) throw new Error(label + ' content.physics.gravity must be a finite number between -50 and 50.');
    out.gravity = Number(physics.gravity);
  }
  if (physics.collisionPlane !== undefined) {
    if (typeof physics.collisionPlane === 'boolean') { if (physics.collisionPlane) out.collisionPlane = -1; }
    else if (Number.isFinite(physics.collisionPlane) && physics.collisionPlane >= -100 && physics.collisionPlane <= 100) out.collisionPlane = Number(physics.collisionPlane);
    else throw new Error(label + ' content.physics.collisionPlane must be boolean or a z-coordinate between -100 and 100.');
  }
  if (physics.rigidBody !== undefined) {
    const rb = physics.rigidBody;
    if (!rb || typeof rb !== 'object' || Array.isArray(rb)) throw new Error(label + ' content.physics.rigidBody must be an object.');
    const rbUnknown = Object.keys(rb).filter(field => !RIGID_BODY_FIELDS.has(field));
    if (rbUnknown.length) throw new Error(label + ' content.physics.rigidBody declares unsupported fields: ' + rbUnknown.join(', ') + '.');
    const type = rb.type ?? 'ACTIVE';
    if (!['ACTIVE', 'PASSIVE'].includes(type)) throw new Error(label + ' content.physics.rigidBody.type must be ACTIVE or PASSIVE.');
    const mass = rb.mass ?? 1;
    const friction = rb.friction ?? 0.5;
    const restitution = rb.restitution ?? 0.2;
    if (!Number.isFinite(mass) || mass < 0.01 || mass > 1000) throw new Error(label + ' rigidBody.mass must be between 0.01 and 1000.');
    if (!Number.isFinite(friction) || friction < 0 || friction > 1) throw new Error(label + ' rigidBody.friction must be between 0 and 1.');
    if (!Number.isFinite(restitution) || restitution < 0 || restitution > 1) throw new Error(label + ' rigidBody.restitution must be between 0 and 1.');
    out.rigidBody = { type, mass, friction, restitution };
  }
  return out;
}

function buildPrimitiveObject(layer, content, transform, keyframes, materialParams, project, presetResolved = null) {
  const primitive = content.primitive || content.object;
  if (!primitive) throw new Error('3D layer ' + layer.id + ' must declare a supported primitive or reference an imported asset with layer.assetId.');
  if (!OBJECTS.has(primitive)) throw new Error('Unsupported Blender primitive: ' + primitive);
  const color = content.color || presetResolved?.color || layer.style?.color || project.brand?.colors?.primary || project.brand?.colors?.accent;
  if (typeof color !== 'string' || !/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(color)) throw new Error('3D layer ' + layer.id + ' must declare a hex color or project brand primary/accent color.');
  const object = { id: safeProjectId(layer.id), primitive, color, transform: validatedTransform(transform, '3D layer ' + layer.id), keyframes };
  if (materialParams) object.material = materialParams;
  if (content.geometryNodes !== undefined) object.geometryNodes = validateGeometryNodesRecipe(content.geometryNodes, '3D layer ' + layer.id);
  if (content.particles !== undefined) object.particles = validateParticles(content.particles, '3D layer ' + layer.id);
  if (content.physics !== undefined) object.physics = validatePhysics(content.physics, '3D layer ' + layer.id);
  return object;
}
function buildAssetObject(layer, content, transform, keyframes, materialParams, project, projectRoot) {
  if (materialParams) throw new Error('3D layer ' + layer.id + ' imports an asset; material parameter overrides apply only to procedural primitives (a color override is supported).');
  if (content.particles !== undefined) throw new Error('3D layer ' + layer.id + ' imports an asset; particles emit only from procedural primitives — declare a primitive emitter.');
  if (content.primitive || content.object) throw new Error('3D layer ' + layer.id + ' cannot declare both assetId and a primitive; imported assets replace procedural geometry.');
  if (typeof layer.assetId !== 'string' || !layer.assetId.trim()) throw new Error('3D layer ' + layer.id + ' assetId must be a non-empty string when provided.');
  if (!projectRoot) throw new Error('3D layer ' + layer.id + ' references asset ' + layer.assetId + ' but no projectRoot was provided to resolve imported assets.');
  const asset = (Array.isArray(project.assets) ? project.assets : []).find(item => item?.id === layer.assetId);
  if (!asset) throw new Error('3D layer ' + layer.id + ' references assetId ' + layer.assetId + ' that is not declared in project.assets.');
  if (typeof asset.uri !== 'string' || !asset.uri.trim()) throw new Error('Asset ' + layer.assetId + ' must declare a non-empty uri path.');
  const uri = asset.uri.trim();
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(uri) || path.isAbsolute(uri) || path.win32.isAbsolute(uri)) throw new Error('Asset ' + layer.assetId + ' uri must be a project-relative path without a scheme; received: ' + uri);
  const extension = path.extname(uri).toLowerCase();
  if (!IMPORT_EXTENSIONS.has(extension)) throw new Error('Asset ' + layer.assetId + ' declares unsupported imported-asset extension ' + (extension || '(none)') + '. Blender imports .glb, .gltf and .obj only.');
  const resolved = path.resolve(projectRoot, uri);
  const relative = path.relative(projectRoot, resolved);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw new Error('Asset ' + layer.assetId + ' uri escapes the project root: ' + uri);
  const object = {
    id: safeProjectId(layer.id),
    asset: { assetId: layer.assetId, uri: relative.split(path.sep).join('/'), format: extension === '.obj' ? 'obj' : 'gltf', path: resolved },
    transform: validatedTransform(transform, '3D layer ' + layer.id),
    keyframes
  };
  const color = content.color || layer.style?.color;
  if (color !== undefined) object.color = validateHexColor(color, '3D layer ' + layer.id + ' color override');
  return object;
}

// M1.5 render quality: EEVEE/Cycles sample counts per named profile. Output
// dimensions and duration are contract-fixed; quality only changes sampling.
export const BLENDER_QUALITY_PROFILES = { draft: 16, standard: 64, high: 128, final: 256 };
const BLENDER_RENDERERS = new Set(['eevee', 'cycles']);

export function buildBlenderSceneSpec(project, scene, { outputDirectory, metadataPath, projectRoot, quality, allowEngineFallback = process.env.MOTION_STUDIO_ALLOW_BLENDER_FALLBACK === '1' } = {}) {
  if (!project?.project || !scene?.id || !Number.isInteger(scene.durationFrames) || scene.durationFrames <= 0) throw new Error('A valid project and scene with integer-frame duration are required.');
  const fps = project.project.frameRate, canvas = project.project.canvas;
  if (!outputDirectory || !metadataPath) throw new Error('Output frame directory and metadata path are required.');
  if (!Number.isInteger(fps?.numerator) || fps.numerator <= 0 || !Number.isInteger(fps.denominator) || fps.denominator <= 0) throw new Error('Project frame rate must be a positive integer rational.');
  if (!Number.isInteger(canvas?.width) || canvas.width <= 0 || !Number.isInteger(canvas?.height) || canvas.height <= 0) throw new Error('Project canvas needs positive integer dimensions.');
  const layers = (scene.layers || []).filter(layer => layer.kind === '3d' && (!layer.engineHint || ['blender', 'auto'].includes(layer.engineHint)));
  if (!layers.length) throw new Error('Scene has no 3D layers assigned to Blender.');
  const objects = layers.map(layer => {
    const content = layer.content || {};
    rejectIfMalformed(content, '3D layer ' + layer.id + ' content');
    const unknownContent = Object.keys(content).filter(key => !CONTENT_FIELDS.has(key));
    if (unknownContent.length) {
      const hint = unknownContent.includes('assetId') ? ' Declare assetId on the layer itself (layer.assetId), not inside content.' : '';
      throw new Error('3D layer ' + layer.id + ' declares unsupported content fields: ' + unknownContent.join(', ') + '. Supported content fields: ' + [...CONTENT_FIELDS].join(', ') + '.' + hint);
    }
    const transform = layer.transform3d || content.transform || {};
    const keyframes = validateKeyframes(content.keyframes, '3D keyframes for layer ' + layer.id, scene.durationFrames, KEYFRAME_FIELDS);
    const presetResolved = content.materialPreset !== undefined ? resolveMaterialPreset(content.materialPreset, content.material || {}) : null;
    const materialParams = validateMaterial(presetResolved ? presetResolved.material : content.material, '3D layer ' + layer.id + ' material');
    if (layer.assetId !== undefined && layer.assetId !== null) return buildAssetObject(layer, content, transform, keyframes, materialParams, project, projectRoot);
    return buildPrimitiveObject(layer, content, transform, keyframes, materialParams, project, presetResolved);
  });
  const outputContract = scene.outputContract;
  if (outputContract !== undefined && outputContract !== null && (typeof outputContract !== 'object' || Array.isArray(outputContract))) throw new Error('Scene outputContract must be an object when provided.');
  if (outputContract?.alpha !== undefined && typeof outputContract.alpha !== 'boolean') throw new Error('Scene outputContract.alpha must be a boolean when provided.');
  if (outputContract?.renderer !== undefined && !BLENDER_RENDERERS.has(outputContract.renderer)) throw new Error('Scene outputContract.renderer must be one of eevee or cycles.');
  const lighting = validateLighting(scene.lighting);
  const qualityName = String(quality ?? 'standard');
  if (!BLENDER_QUALITY_PROFILES[qualityName]) throw new Error('Blender render quality must be one of ' + Object.keys(BLENDER_QUALITY_PROFILES).join(', ') + '.');
  const cycles = outputContract?.renderer === 'cycles' || scene.production?.cycles !== undefined
    ? validateCyclesSettings(scene.production?.cycles, qualityName)
    : null;
  return {
    schemaVersion: '1.0', projectId: safeProjectId(project.project.id), sceneId: safeProjectId(scene.id),
    width: canvas.width, height: canvas.height, fpsNumerator: fps.numerator, fpsDenominator: fps.denominator,
    durationFrames: scene.durationFrames, alpha: Boolean(outputContract?.alpha),
    quality: { name: qualityName, samples: BLENDER_QUALITY_PROFILES[qualityName] },
    ...(outputContract?.renderer ? { renderer: outputContract.renderer } : {}),
    ...(allowEngineFallback ? { allowEngineFallback: true } : {}),
    ...(cycles ? { cycles } : {}),
    camera: validateCamera(scene.camera, scene.durationFrames),
    ...(lighting ? { lighting } : {}),
    objects, outputDirectory: path.resolve(outputDirectory), metadataPath: path.resolve(metadataPath)
  };
}

export function planBlenderFrameRecovery(durationFrames, frames) {
  if (!Number.isInteger(durationFrames) || durationFrames <= 0) throw new Error('durationFrames must be a positive integer.');
  if (!Array.isArray(frames)) throw new Error('frames must be an array of { frame, bytes } records.');
  const usable = new Map();
  for (const record of frames) {
    if (!record || !Number.isInteger(record.frame) || record.frame < 0 || !Number.isFinite(record.bytes)) throw new Error('frames must be an array of { frame, bytes } records.');
    if (record.bytes > 0) usable.set(record.frame, record);
  }
  const expected = Array.from({ length: durationFrames }, (_, index) => index);
  return {
    recovered: expected.filter(frame => usable.has(frame)),
    missing: expected.filter(frame => !usable.has(frame)),
    unexpected: frames.map(record => record.frame).filter(frame => frame >= durationFrames)
  };
}

function blenderEnginePaths(root, sceneId) {
  const engineRoot = path.join(root, 'engines', 'blender', sceneId);
  return {
    engineRoot,
    framesDir: path.join(engineRoot, 'frames'),
    specPath: path.join(engineRoot, 'scene-spec.json'),
    driverPath: path.join(engineRoot, 'motion-studio-driver.py'),
    metadataPath: path.join(engineRoot, 'scene-output.json')
  };
}

// Containment + regular-file verification for imported assets, mirroring the
// asset-registry conventions (no symlinks anywhere along the relative path).
async function assertImportedAssetFile(root, asset) {
  const relative = path.relative(root, asset.path);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw new Error('Imported asset path escapes the project root: ' + asset.uri);
  let current = root;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    let info;
    try { info = await lstat(current); }
    catch { throw new Error('Imported asset file is missing: ' + current); }
    if (info.isSymbolicLink()) throw new Error('Imported asset path must not traverse symlinks: ' + asset.uri);
  }
  const info = await lstat(asset.path);
  if (!info.isFile()) throw new Error('Imported asset must be a regular file: ' + asset.path);
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export function blenderSpecHash(spec) {
  const { outputDirectory: _out, metadataPath: _meta, singleFrame: _single, frames: _frames, specHash: _hash, ...canonical } = spec || {};
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

export function validatePngIntegrity(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 33) return { valid: false, reason: 'too-short' };
  if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return { valid: false, reason: 'bad-signature' };
  let offset = 8;
  let sawIhdr = false;
  let sawIend = false;
  while (offset + 8 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    const nextOffset = offset + 12 + length;
    if (nextOffset > bytes.length) return { valid: false, reason: 'truncated-chunk' };
    if (offset === 8) {
      if (type !== 'IHDR' || length !== 13) return { valid: false, reason: 'missing-ihdr' };
      sawIhdr = true;
    }
    if (type === 'IEND') {
      if (length !== 0) return { valid: false, reason: 'invalid-iend' };
      sawIend = true;
      offset = nextOffset;
      break;
    }
    offset = nextOffset;
  }
  if (!sawIhdr) return { valid: false, reason: 'missing-ihdr' };
  if (!sawIend) return { valid: false, reason: 'missing-iend' };
  if (offset !== bytes.length) return { valid: false, reason: 'trailing-bytes' };
  return { valid: true, reason: null };
}

async function hasValidPngHeader(file) {
  const bytes = await readFile(file);
  return validatePngIntegrity(bytes).valid;
}

async function collectFrameEvidence(framesDir, durationFrames, { validatePng = false } = {}) {
  const names = (await readdir(framesDir)).filter(name => /^frame_\d+\.png$/i.test(name)).sort();
  const records = [];
  for (const name of names) {
    const file = path.join(framesDir, name);
    const info = await stat(file);
    let bytes = info.isFile() ? info.size : 0;
    if (validatePng && bytes > 0 && !(await hasValidPngHeader(file))) bytes = 0;
    records.push({ frame: Number(name.slice('frame_'.length, -'.png'.length)), bytes, file });
  }
  const plan = planBlenderFrameRecovery(durationFrames, records);
  const byFrame = new Map(records.map(record => [record.frame, record]));
  return {
    evidence: plan.recovered.map(frame => ({ file: byFrame.get(frame).file, bytes: byFrame.get(frame).bytes })),
    recovered: plan.recovered,
    missing: plan.missing,
    unexpected: plan.unexpected
  };
}

function resolveBlenderExecutable() {
  return process.env.BLENDER_BIN || process.env.BLENDER_PATH || resolveBlenderCommand() || 'blender';
}

async function runBlender({ engineRoot, specPath, driverPath, threads, signal, onLine }) {
  const args = ['--background', '--factory-startup'];
  if (threads !== undefined) args.push('--threads', String(threads));
  args.push('--python', driverPath, '--', '--spec', specPath);
  const blenderBin = resolveBlenderExecutable();
  return await new Promise((resolve, reject) => {
    const child = spawn(blenderBin, args, { cwd: engineRoot, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], signal });
    let stdout = '', stderr = '';
    for (const [stream, name] of [[child.stdout, 'stdout'], [child.stderr, 'stderr']]) {
      stream.setEncoding('utf8'); stream.on('data', chunk => { if (name === 'stdout') stdout += chunk; else stderr += chunk; onLine({ stream: name, text: chunk }); });
    }
    child.once('error', error => reject(error.name === 'AbortError' ? new Error('Blender render aborted via AbortSignal.') : error));
    child.once('close', code => {
      if (signal?.aborted) return reject(new Error('Blender render aborted via AbortSignal.'));
      code === 0 ? resolve({ code, stdout, stderr }) : reject(new Error('Blender render failed with exit code ' + code + '\n' + (stderr || stdout).slice(-8000)));
    });
  });
}

export async function renderBlenderScene(project, scene, { projectRoot, signal, onLine = () => {}, threads, quality, resume = false } = {}) {
  if (!projectRoot) throw new Error('A projectRoot is required for Blender output isolation.');
  const qualityName = String(quality ?? 'standard');
  if (!BLENDER_QUALITY_PROFILES[qualityName]) throw new Error('Blender render quality must be one of ' + Object.keys(BLENDER_QUALITY_PROFILES).join(', ') + '.');
  const projectId = safeProjectId(project?.project?.id), sceneId = safeProjectId(scene?.id);
  const root = path.resolve(projectRoot), { engineRoot, framesDir, specPath, driverPath, metadataPath } = blenderEnginePaths(root, sceneId);
  const rootRelative = path.relative(root, engineRoot);
  if (rootRelative.startsWith('..') || path.isAbsolute(rootRelative)) throw new Error('Blender output path escaped the project root.');
  if (threads !== undefined && (!Number.isInteger(threads) || threads < 1 || threads > 64)) throw new Error('threads must be a positive integer when provided.');
  const spec = buildBlenderSceneSpec(project, scene, { outputDirectory: framesDir, metadataPath, projectRoot: root, quality: qualityName });
  const specHash = blenderSpecHash(spec);
  for (const object of spec.objects) if (object.asset) await assertImportedAssetFile(root, object.asset);

  let resumed = false;
  let skippedFrames = 0;
  let renderedFrames = Array.from({ length: scene.durationFrames }, (_, index) => index);
  let invalidatedReason = null;
  let result = { code: 0, stdout: '', stderr: '' };
  let skipFullRun = false;

  if (resume) {
    let priorSpec = null;
    try { priorSpec = JSON.parse(await readFile(specPath, 'utf8')); } catch {}
    if (!priorSpec) {
      invalidatedReason = 'no-prior-spec';
    } else if ((priorSpec.specHash || blenderSpecHash(priorSpec)) !== specHash) {
      invalidatedReason = 'spec-changed';
    } else {
      await mkdir(framesDir, { recursive: true });
      const priorEvidence = await collectFrameEvidence(framesDir, scene.durationFrames, { validatePng: true });
      if (priorEvidence.unexpected.length) {
        invalidatedReason = 'unexpected-frames';
      } else if (priorEvidence.recovered.length > 0) {
        resumed = true;
        skippedFrames = priorEvidence.recovered.length;
        renderedFrames = priorEvidence.missing;
        if (priorEvidence.missing.length === 0) {
          // Verify metadata exists before trusting a fully cached sequence.
          try { await stat(metadataPath); skipFullRun = true; }
          catch { skipFullRun = false; renderedFrames = [0]; }
        }
      }
    }
  }

  if (!resumed) {
    await rm(framesDir, { recursive: true, force: true });
    await mkdir(framesDir, { recursive: true });
  }
  const runSpec = { ...spec, specHash, ...(resumed && renderedFrames.length > 0 && renderedFrames.length < scene.durationFrames ? { frames: renderedFrames } : {}) };
  await writeFile(specPath, JSON.stringify(runSpec, null, 2) + '\n');
  await writeFile(driverPath, PYTHON_DRIVER, 'utf8');
  if (!skipFullRun) {
    result = await runBlender({ engineRoot, specPath, driverPath, threads, signal, onLine });
  }
  let { evidence, missing, unexpected } = await collectFrameEvidence(framesDir, scene.durationFrames, { validatePng: resume });
  if (unexpected.length) throw new Error('Blender emitted frames outside the scene duration: ' + unexpected.join(', ') + '.');
  const retriedFrames = [];
  let lastRecoveryError = null;
  if (missing.length) {
    // Recovery pass: each missing or empty frame is re-rendered exactly once
    // in single-frame mode; sibling frames already on disk are untouched. A
    // failed retry is recorded and the loop continues so the final error can
    // list every frame that is still missing.
    for (const frame of missing) {
      if (signal?.aborted) throw new Error('Blender render aborted via AbortSignal.');
      retriedFrames.push(frame);
      try {
        await renderBlenderFrame(project, scene, { projectRoot: root, frame, signal, onLine, threads, quality: qualityName });
      } catch (error) {
        if (signal?.aborted) throw new Error('Blender render aborted via AbortSignal.');
        lastRecoveryError = error;
      }
      ({ evidence, missing, unexpected } = await collectFrameEvidence(framesDir, scene.durationFrames, { validatePng: resume }));
      if (unexpected.length) throw new Error('Blender emitted frames outside the scene duration: ' + unexpected.join(', ') + '.');
    }
    await writeFile(specPath, JSON.stringify({ ...spec, specHash }, null, 2) + '\n');
  } else if (resumed && runSpec.frames) {
    await writeFile(specPath, JSON.stringify({ ...spec, specHash }, null, 2) + '\n');
  }
  if (missing.length) {
    const detail = lastRecoveryError ? ' Last recovery error: ' + lastRecoveryError.message : '';
    throw new Error('Blender frames failed after one recovery pass: frames ' + missing.join(', ') + ' are still missing or empty.' + detail);
  }
  const metadata = JSON.parse(await readFile(metadataPath, 'utf8'));
  const firstFramePath = evidence[0].file;
  const probe = await new Promise((resolve, reject) => {
    const ffprobeBin = resolveMediaExecutable('ffprobe').executable || 'ffprobe';
    const child = spawn(ffprobeBin, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,codec_name,pix_fmt', '-of', 'json', firstFramePath], { cwd: engineRoot, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], signal });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve(JSON.parse(stdout)) : reject(new Error('FFprobe could not inspect the Blender frame: ' + stderr.slice(-4000))));
  });
  const frameMetadata = probe.streams?.[0];
  if (!frameMetadata || frameMetadata.width !== project.project.canvas.width || frameMetadata.height !== project.project.canvas.height) throw new Error('Blender frame dimensions do not match the project canvas.');
  return {
    projectId, sceneId, engine: 'blender', renderer: metadata.renderer, requestedRenderer: metadata.requestedRenderer || null, quality: metadata.quality || { name: qualityName, samples: BLENDER_QUALITY_PROFILES[qualityName] }, blenderVersion: metadata.blenderVersion, threads: threads ?? null, frameRate: project.project.frameRate,
    durationFrames: scene.durationFrames, width: metadata.width, height: metadata.height, alpha: metadata.alpha,
    framesDirectory: framesDir, frameCount: evidence.length, firstFrame: evidence[0], lastFrame: evidence[evidence.length - 1], retriedFrames,
    resume: { enabled: Boolean(resume), resumed, skippedFrames, renderedFrames, invalidatedReason, specHash },
    frameEvidenceDigest: createHash('sha256').update(JSON.stringify(evidence)).digest('hex'), frameMetadata, metadata, process: { code: result.code, logTail: (result.stderr || result.stdout).slice(-4000) }, verified: true
  };
}

// Recovery primitive: re-render exactly one frame of a scene into the standard
// frames directory using the driver's single-frame spec flag. Used by the
// renderBlenderScene recovery pass and available for targeted re-renders.
export async function renderBlenderFrame(project, scene, { projectRoot, frame, signal, onLine = () => {}, threads, quality } = {}) {
  if (!projectRoot) throw new Error('A projectRoot is required for Blender output isolation.');
  if (!Number.isInteger(frame) || frame < 0) throw new Error('frame must be a non-negative integer.');
  if (!Number.isInteger(scene?.durationFrames) || frame >= scene.durationFrames) throw new Error('frame ' + frame + ' falls outside the scene duration.');
  if (threads !== undefined && (!Number.isInteger(threads) || threads < 1 || threads > 64)) throw new Error('threads must be a positive integer when provided.');
  const qualityName = String(quality ?? 'standard');
  if (!BLENDER_QUALITY_PROFILES[qualityName]) throw new Error('Blender render quality must be one of ' + Object.keys(BLENDER_QUALITY_PROFILES).join(', ') + '.');
  const projectId = safeProjectId(project?.project?.id), sceneId = safeProjectId(scene?.id);
  const root = path.resolve(projectRoot), { engineRoot, framesDir, specPath, driverPath, metadataPath } = blenderEnginePaths(root, sceneId);
  const rootRelative = path.relative(root, engineRoot);
  if (rootRelative.startsWith('..') || path.isAbsolute(rootRelative)) throw new Error('Blender output path escaped the project root.');
  const spec = buildBlenderSceneSpec(project, scene, { outputDirectory: framesDir, metadataPath, projectRoot: root, quality: qualityName });
  for (const object of spec.objects) if (object.asset) await assertImportedAssetFile(root, object.asset);
  await mkdir(framesDir, { recursive: true });
  await writeFile(specPath, JSON.stringify({ ...spec, singleFrame: frame }, null, 2) + '\n');
  await writeFile(driverPath, PYTHON_DRIVER, 'utf8');
  await runBlender({ engineRoot, specPath, driverPath, threads, signal, onLine });
  const file = path.join(framesDir, 'frame_' + String(frame).padStart(4, '0') + '.png');
  let info;
  try { info = await stat(file); }
  catch { throw new Error('Blender single-frame render produced no usable frame ' + frame + ' at ' + file); }
  if (!info.isFile() || info.size === 0) throw new Error('Blender single-frame render produced no usable frame ' + frame + ' at ' + file);
  return { projectId, sceneId, engine: 'blender', frame, file, bytes: info.size, verified: true };
}

// Phase 3 Task 3.1: adapter-sdk 5-method lifecycle facade preserving all existing exports.
export async function createBlenderAdapter({ renderFn = renderBlenderScene } = {}) {
  const { BUILTIN_ADAPTER_MANIFESTS, defineAdapter } = await import('../../adapter-sdk/src/index.mjs');
  const manifest = BUILTIN_ADAPTER_MANIFESTS.find(item => item.id === 'motion.blender');
  let activeController = null;
  return defineAdapter(manifest, {
    validate(project) {
      const issues = [];
      for (const scene of project?.scenes || []) {
        if (!Number.isInteger(scene?.durationFrames) || scene.durationFrames <= 0) {
          issues.push({ code: 'BLENDER_INVALID_DURATION', severity: 'error', message: `Scene ${scene?.id} needs positive integer durationFrames.` });
        }
      }
      return { valid: issues.length === 0, issues };
    },
    async prepare(_project, options = {}) {
      return { ready: true, sceneId: options.scene?.id || options.sceneId || null };
    },
    async render(project, options = {}) {
      activeController = new AbortController();
      const signal = options.signal || activeController.signal;
      const scene = options.scene || project?.scenes?.find(s => s?.id === options.sceneId) || project?.scenes?.[0];
      try {
        return await renderFn(project, scene, { ...options, signal });
      } finally {
        activeController = null;
      }
    },
    cancel(reason = 'Cancelled') {
      activeController?.abort(new Error(reason));
      return { cancelled: true };
    },
    dispose() {
      activeController = null;
      return { disposed: true };
    }
  });
}
