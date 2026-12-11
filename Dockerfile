# Db2 for z/OS DRDA emulator. Configure with DB2EMU_* variables or flags:
#   docker run --rm -p 50446:50446 -e DB2EMU_DATE_FORMAT=USA IMAGE
#   docker run --rm -p 50446:50446 IMAGE --profile ibmi
FROM node:22-alpine AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY tsconfig.json tsup.config.ts ./
COPY src ./src
RUN pnpm build

# The emulator has no runtime dependencies, only Node's built-in node:sqlite.
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production \
    NODE_NO_WARNINGS=1 \
    DB2EMU_HOST=0.0.0.0 \
    DB2EMU_PORT=50446
COPY package.json LICENSE ./
COPY --from=build /app/dist ./dist
USER node
EXPOSE 50446
ENTRYPOINT ["node", "dist/cli.js"]
