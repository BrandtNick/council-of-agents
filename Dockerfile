FROM node:26-slim AS base
WORKDIR /srv
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY public ./public

FROM base AS test
RUN npm ci
COPY tsconfig.json ./
COPY councils ./councils
COPY test ./test
COPY demo ./demo
CMD ["npm", "test"]

FROM base AS run
ENTRYPOINT ["node", "src/main.ts"]
