doctor:
	node scripts/doctor.mjs

up:
	docker compose up -d --build

demo:
	docker compose exec agent browsewalker seed --break all
	docker compose exec agent browsewalker run

test:
	npm test

.PHONY: doctor up demo test
