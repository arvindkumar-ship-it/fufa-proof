# Build for the SolverFunction Lambda (python3.12 zip, x86_64), used by `sam build`.
# Wheels are fetched for Lambda's platform, so no Docker and no local Python 3.12 are needed.
build-SolverFunction:
	python3 -m pip install --quiet --upgrade --target "$(ARTIFACTS_DIR)" \
		--platform manylinux_2_28_x86_64 --implementation cp --python-version 3.12 \
		--only-binary=:all: -r requirements.txt
	cp solver.py handler.py "$(ARTIFACTS_DIR)/"
	rm -rf "$(ARTIFACTS_DIR)"/bin "$(ARTIFACTS_DIR)"/*/tests "$(ARTIFACTS_DIR)"/pandas/tests
	find "$(ARTIFACTS_DIR)" -name "__pycache__" -prune -exec rm -rf {} +
