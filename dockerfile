# Use a lightweight Python base image
FROM python:3.11-slim

# Install system dependencies for Manim and pycairo
RUN apt-get update && apt-get install -y \
    ffmpeg \
    libcairo2-dev \
    libpango1.0-dev \
    pkg-config \
    python3-dev \
    texlive-latex-base \
    gcc \
    g++ \
    build-essential \
    && rm -rf /var/lib/apt/lists/*

# Upgrade pip and install Manim
RUN pip install --upgrade pip && pip install manim

# Set working directory
WORKDIR /app

# Copy your project files
COPY . /app

# Default command (optional)
CMD ["python3"]
