.PHONY: dev web website build test test-go test-web test-website lint

web:
	cd web && bun install && bun run build

website:
	cd website && bun install && bun run build

build: web website
	go build -o bin/phoedox ./cmd/phoedox
	go build -o bin/phx ./cmd/phx
	go build -o bin/phoedox-website ./cmd/phoedox-website
	go build -o bin/phoedox-runner ./cmd/phoedox-runner

# Go, web and website tests run side by side.
test:
	$(MAKE) -j3 --no-print-directory test-go test-web test-website

test-go:
	go test ./...

test-web:
	cd web && bun test

test-website:
	cd website && bun test

lint:
	gofmt -l . | (! grep .)
	go vet ./...
	cd web && bun run typecheck
	cd website && bun run typecheck

dev:
	@echo "Terminal 1: go run ./cmd/phoedox   Terminal 2: cd web && bun run dev"
