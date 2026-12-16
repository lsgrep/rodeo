# This directory alone is the build context. Do not include the project or host credentials.
FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl git make g++ python3 ripgrep chromium fonts-liberation \
    && rm -rf /var/lib/apt/lists/*
RUN corepack enable \
    && npm install --global --no-audit --no-fund @openai/codex@0.177.4 @anthropic-ai/claude-code@2.1.296 playwright-core@1.66.0 pnpm bun \
    && npm cache clean --force
RUN curl -fsSL --retry 3 'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/linux-arm/cli_linux_arm64.tar.gz' -o /tmp/agy.tar.gz \
    && echo '9d8cd240217558b6bfd78d1128f61972266e2da8461f1c0a099e211042847863c50bc9873232f3927b123901585faa8513375b614cd4318817452b41562f0e83  /tmp/agy.tar.gz' | sha512sum -c - \
    && tar -C /tmp -xzf /tmp/agy.tar.gz antigravity && install /tmp/antigravity /usr/local/bin/agy \
    && rm /tmp/antigravity /tmp/agy.tar.gz
ENV HOME=/home/node NODE_PATH=/usr/local/lib/node_modules
USER node
WORKDIR /home/node
