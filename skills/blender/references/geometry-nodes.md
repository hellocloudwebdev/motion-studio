# Native Geometry Nodes: real node-tree workflow

## Do not confuse recipes with Geometry Nodes
Motion Studio's current four `geometryNodes` recipes map to modifiers/object duplication. They do not construct a Blender `GeometryNodeTree`. If the brief requires native node graphs, simulation zones, exposed group inputs, procedural scattering or assetized node groups, this must use a real Blender Geometry Nodes workflow with a verified version/API path. Do not claim the adapter's recipes meet that requirement.

## Design the field graph first
For each value, identify its domain and consumer: point/vertex, edge, face, spline, instance or a single value. A field is evaluated where it is consumed; it is not automatically a stored attribute. Use Capture Attribute or Store Named Attribute when a value must persist or cross a geometry/material boundary. Make domain conversion explicit.

## Build phases
1. Write down the dataflow and list expected nodes/sockets.
2. Create or reuse a named `GeometryNodeTree`; configure `is_modifier` and interface sockets explicitly.
3. Create nodes, set node properties before linking, resolve socket identifiers against the installed API, then link. Avoid relying on socket display labels alone when identifiers exist.
4. Attach the node group to a test object and set modifier inputs. Use a generated disposable scene rather than the user's original file.
5. Evaluate the depsgraph and inspect mesh/instance counts, bounding boxes, attributes, transforms and bounds.
6. Render multiple views and frames; inspect instances, intersections, orientation, masks and temporal stability.
7. Test object rotation and changed input resolution. Verify object-space/world-space behavior and selection robustness.
8. Package reusable assets with named inputs, defaults, ranges, labels and documentation; test on a second unrelated object.

## Node architecture patterns
- Scatter: density mask + surface normal/slope + seeded instance selection; keep instances until downstream work requires realization.
- Curve array: sample curve, tangent-aligned instance, controlled rotation/offset and endpoint policy.
- Procedural growth: Repeat Zone for bounded repeated geometry operations when state does not require history.
- Stateful movement/particles: Simulation Zone only when prior-frame state is necessary; explicitly define initial state and cache range.
- Attribute flow: create attributes on the right domain and name them for shader/export consumers.

## Acceptance
Graph has no missing links/warnings; group interface is reusable; expected geometry and attributes are measured; transforms and scaling are robust; animation is deterministic or properly baked; visual review passes; generated `.blend` and exports reopen successfully.
