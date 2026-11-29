# syntax=docker/dockerfile:1
# phoedox-runner (ADR-0094): runs the tools of coding agents that Phoedox
# runs for a hand-off. Build from the repository root:
#   docker build -f deploy/runner/Dockerfile .
# The image has a shell and git so the agent can run commands when the
# runner is started with --allow-commands (PHOEDOX_RUNNER_COMMANDS=true).
# Add the repository's toolchain (Go, Node, Java …) in an image of your own:
#   FROM ghcr.io/phoedox/phoedox-runner:main
#   USER root
#   RUN apt-get update && apt-get install -y --no-install-recommends golang && rm -rf /var/lib/apt/lists/*
#   USER runner
FROM golang:1.27 AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
ARG VERSION=main
RUN CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.Version=${VERSION}" -o /out/phoedox-runner ./cmd/phoedox-runner

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git make \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --create-home --uid 10001 runner && mkdir -p /work && chown runner /work
COPY --from=build /out/phoedox-runner /usr/local/bin/phoedox-runner
USER runner
ENV PHOEDOX_RUNNER_WORK=/work
WORKDIR /work
ENTRYPOINT ["/usr/local/bin/phoedox-runner"]
