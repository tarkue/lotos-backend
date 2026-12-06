FROM node:22-bookworm-slim AS build
WORKDIR /lumi
COPY package*.json ./
RUN npm ci --ignore-scripts
COPY index.html ./
COPY src/ src/
RUN npm run build && npm prune --omit=dev --ignore-scripts

FROM node:22-bookworm-slim AS h5p-core
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl
COPY prepare-core.sh /prepare-core.sh
RUN sh /prepare-core.sh /core-assets

FROM node:22-bookworm-slim
WORKDIR /lumi
ENV NODE_ENV=production PORT=8080 H5P_DATA_DIR=/data
COPY --from=build /lumi/node_modules ./node_modules
COPY --from=build /lumi/dist ./dist
COPY --from=h5p-core /core-assets ./core-assets
COPY server.mjs LICENSE ./
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 8080
CMD ["node", "server.mjs"]
