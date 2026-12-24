FROM node:22-alpine AS build
WORKDIR /src
COPY modules/package.json modules/package-lock.json ./
RUN npm ci
COPY modules/tsconfig.json modules/embed-shop.mjs modules/append-vendor.mjs ./
COPY modules/vendor ./vendor
COPY data/pb_shop_prices.csv data/follower-pets.json ./data/
COPY modules/src ./src
RUN npm run build

FROM heroiclabs/nakama:3.41.0
COPY --from=build /src/build/index.js /nakama/data/modules/index.js
COPY modules/lua/social_hooks.lua /nakama/data/modules/social_hooks.lua
