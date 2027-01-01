# Blender particles and physical simulation

## Classify motion
- Pure function of time: drive from frame/time fields; no simulation cache needed.
- History-dependent state: use rigid-body/cloth/particle/Geometry Nodes simulation with an explicit cache.
- Current Motion Studio adapter particle feature: seeded, bounded emitter with instanced spheres, maximum 5,000; no general collisions/dynamics/bake contract.

## Rigid-body setup
Confirm real-world scene scale, applied transforms, collision shape, mass, friction, restitution, gravity, solver steps/substeps, constraints and collision margins. Avoid high-speed tunneling; verify contact geometry.

## Bake protocol
1. Fix solver settings and frame range before baking.
2. Clear stale cache; set range and cache location.
3. Bake sequentially and capture explicit success/failure. Never swallow exceptions.
4. Verify cache status, first/middle/last frames, expected object transforms and deterministic re-open.
5. Test random-access render at non-sequential frame order. If results differ, cache is not delivery-ready.
6. Store cache metadata, scene-spec hash, Blender version and hashes alongside the project.

## Particle simulation
Use a particle approach only when its behavior and current Blender version are verified. Record emitter, distribution, seed, count, lifetime, forces, collision behavior, instancing/object source and render settings. Use simulation caching for random frame access. For high counts, use instances and measure memory/render time.

## Geometry Nodes simulation
Simulation Zones store prior-frame state. Define state attributes, initial geometry, per-step updates, reset behavior, cache and bake plan. If no prior-frame state is required, use a stateless field driven by Scene Time instead.

## Acceptance
Check cache existence and coverage, deterministic frame access, no NaN/exploding geometry, no missed collisions, expected count/trajectory, correct frame range and visual continuity. Report any bake errors as blockers.
