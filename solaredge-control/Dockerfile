ARG BUILD_FROM
# hadolint ignore=DL3006
FROM ${BUILD_FROM}

ENV LANG=C.UTF-8

# nodejs 20+ required for native fetch and getSetCookie(). The alpine 3.19
# base ships nodejs 20.
RUN apk add --no-cache nodejs npm jq

WORKDIR /app

COPY package.json ./
COPY src ./src

RUN npm install --omit=dev --no-audit --no-fund || true

COPY run.sh /run.sh
RUN chmod +x /run.sh

CMD ["/run.sh"]
