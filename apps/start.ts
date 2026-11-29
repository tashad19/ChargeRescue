// Single container image, two roles: the same Dockerfile builds both Condense applications.
//   ROLE=transform (default)  -> custom transform
//   ROLE=simulator            -> custom input connector (synthetic fleet)
const role = process.env.ROLE ?? "transform";

if (role === "transform") await import("./transform/src/index.ts");
else if (role === "simulator") await import("./simulator/src/index.ts");
else throw new Error(`Unknown ROLE "${role}" (use transform | simulator)`);
