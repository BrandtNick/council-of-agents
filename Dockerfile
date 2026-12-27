FROM python:3.13-slim AS base
WORKDIR /srv
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app ./app

FROM base AS test
COPY requirements-dev.txt .
RUN pip install --no-cache-dir -r requirements-dev.txt
COPY councils ./councils
COPY tests ./tests
COPY demo ./demo
CMD ["python", "-m", "pytest", "-q", "-p", "no:cacheprovider"]

FROM base AS run
ENTRYPOINT ["python", "-m", "app"]
