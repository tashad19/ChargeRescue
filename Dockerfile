# Container for the ChargeRescue custom transform deployed on Condense.
# Build context is the repository root (Condense Applications builds from the repo).
FROM node:24-alpine

WORKDIR /app
ENV NODE_ENV=production

COPY apps/transform/package.json apps/transform/package.json
RUN cd apps/transform && npm install --omit=dev --no-audit --no-fund

COPY packages/engine/src packages/engine/src
COPY packages/kafka/src packages/kafka/src
COPY apps/transform/src apps/transform/src

USER node
EXPOSE 8080
# Node 24 runs the TypeScript sources directly (type stripping), so there is no build step.
CMD ["node", "apps/transform/src/index.ts"]
