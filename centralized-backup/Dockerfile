# --- build stage: bundle the TypeScript sources into a single index.js ---
FROM node:26-alpine AS build
WORKDIR /src
COPY src/package.json src/package-lock.json src/.npmrc ./
RUN npm ci
COPY src/ ./
RUN npm run typecheck && npm run build

# --- runtime stage ---
FROM node:26-alpine

WORKDIR /app

RUN apk add --no-cache \
    acl-dev \
    bash \
    bzip2 \
    ca-certificates \
    curl \
    g++ \
    gcc \
    linux-headers \
    lz4-dev \
    mariadb-client \
    nodejs \
    openssh-client \
    openssl \
    openssl-dev \
    postgresql-client \
    py3-pip \
    python3 \
    python3-dev \
    xxhash-dev \
    zstd-dev
RUN pip3 install --break-system-packages -U pip setuptools wheel \
    && pip3 install --break-system-packages borgbackup==1.4.5 borgmatic==2.2.1

# kubectl — pinned, sha256 verified. Version should be within one minor version of the
# cluster (see K3S_VERSION in .cluster.env). The image is built for amd64 (Hetzner cx* servers).
ARG KUBECTL_VERSION=v1.33.6
RUN curl -fsSL -o /usr/local/bin/kubectl \
        https://dl.k8s.io/release/${KUBECTL_VERSION}/bin/linux/amd64/kubectl \
    && echo "d25d9b63335c038333bed785e9c6c4b0e41d791a09cac5f3e8df9862c684afbe  /usr/local/bin/kubectl" | sha256sum -c - \
    && chmod 0755 /usr/local/bin/kubectl

# restic — pinned static binary, sha256 verified.
ARG RESTIC_VERSION=0.20.0
RUN curl -fsSL -o /tmp/restic.bz2 \
        https://github.com/restic/restic/releases/download/v${RESTIC_VERSION}/restic_${RESTIC_VERSION}_linux_amd64.bz2 \
    && echo "0ccd9fa7885074a24603b051e01bf9bd8b5e45d6a1791e9d9887e9e9372107f7  /tmp/restic.bz2" | sha256sum -c - \
    && bunzip2 /tmp/restic.bz2 \
    && install -m 0755 /tmp/restic /usr/local/bin/restic \
    && rm -f /tmp/restic.bz2

COPY borgmatic-config.yaml /etc/borgmatic/config.yaml
COPY --from=build /src/build/index.js /app/index.js

# this must run as root (privileged) to bind-mount the local volumes of the host
CMD ["node", "index.js"]
