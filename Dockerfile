# One image for both Condense applications. Build context is the repository root.
#   ROLE=transform (default) -> custom transform (decision engine)
#   ROLE=router              -> custom transform (routes incidents to their own topic)
#   ROLE=simulator           -> custom input connector
FROM node:24-alpine

WORKDIR /app
ENV NODE_ENV=production

# Dependencies live at /app so every role resolves them.
RUN echo '{"private":true,"type":"module"}' > package.json \
 && npm install --omit=dev --no-audit --no-fund kafkajs@2.2.4

COPY packages/engine/src packages/engine/src
COPY packages/kafka/src packages/kafka/src
COPY apps/transform/src apps/transform/src
COPY apps/router/src apps/router/src
COPY apps/simulator/src apps/simulator/src
COPY apps/start.ts apps/start.ts

USER node
EXPOSE 8080
# Node 24 runs the TypeScript sources directly (type stripping), so there is no build step.
CMD ["node", "apps/start.ts"]
