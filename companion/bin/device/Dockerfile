FROM node:22-bookworm
WORKDIR /opt/workspace
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund --ignore-scripts && npm cache clean --force && ./node_modules/.bin/codex --version
WORKDIR /workspace
USER node
