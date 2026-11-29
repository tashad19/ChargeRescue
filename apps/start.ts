// Single container image, three roles: the same Dockerfile builds every Condense application.
//   ROLE=transform (default)  -> custom transform: decision engine
//   ROLE=router               -> custom transform: routes incident events to their own topic
//   ROLE=simulator            -> custom input connector (synthetic fleet)
const role = process.env.ROLE ?? "transform";

if (role === "transform") await import("./transform/src/index.ts");
else if (role === "router") await import("./router/src/index.ts");
else if (role === "simulator") await import("./simulator/src/index.ts");
else throw new Error(`Unknown ROLE "${role}" (use transform | router | simulator)`);
