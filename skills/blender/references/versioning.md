# Blender and add-on version compatibility

## Runtime discovery
Record `bpy.app.version`, `bpy.app.version_string`, build hash when available, OS, render device, installed add-ons/extensions and adapter version. Probe each feature used in the project. Do not infer availability from an old tutorial or a package name.

## API migration
Blender 5.x changes can affect Grease Pencil, particles, Geometry Nodes sockets, render engine identifiers, color management, baking operators and extension APIs. For each operator/property: inspect current RNA/API docs or live API help, check the property exists, use correct context/poll requirements and add a small isolated test.

## Version pinning
A deliverable should record exact Blender binary/version and important add-ons. Keep `.blend` saved in a compatibility-aware version. Do not open and resave the only copy in a newer Blender without user approval.

## Testing tiers
- Schema/unit tests for declarative spec and bounds.
- Headless integration test for object creation, render-engine activation, settings, output and metadata.
- Feature tests for actual GN graphs, particles and physics cache.
- Recovery tests with missing, truncated, wrong-size and corrupted images.
- Visual regression contact sheet for materials, lighting, animation and alpha.

## Reporting
Distinguish API presence, successful object creation, successful render, successful cache bake and accepted visual output. These are different verification levels.
