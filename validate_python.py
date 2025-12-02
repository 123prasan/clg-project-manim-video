#!/usr/bin/env python3
"""
validate_python.py
Simple AST-based validator for generated Python scripts.
Exits 0 when script is considered safe, non-zero otherwise.

Checks performed:
- Disallow imports of dangerous modules: os, sys, subprocess, socket, shutil, pathlib, importlib
- Disallow use of exec/eval/compile
- Disallow calls to open() (file I/O) and __import__
- Allow imports of 'manim' and 'math' and builtins usage only for safe names

Usage: python validate_python.py path/to/script.py
"""
import ast
import sys

DANGEROUS_MODULES = {"os", "sys", "subprocess", "socket", "shutil", "pathlib", "importlib", "multiprocessing", "threading"}
DANGEROUS_NAMES = {"eval", "exec", "compile", "open", "__import__"}
ALLOWED_MODULES = {"manim", "math", "typing", "dataclasses"}


def main(path):
    try:
        with open(path, "r", encoding="utf-8") as f:
            src = f.read()
    except Exception as e:
        print(f"ERROR: Could not read file: {e}")
        return 2

    try:
        tree = ast.parse(src, filename=path)
    except SyntaxError as e:
        print(f"SYNTAX_ERROR: {e}")
        return 3

    class Validator(ast.NodeVisitor):
        def __init__(self):
            self.errors = []

        def visit_Import(self, node):
            for alias in node.names:
                name = alias.name.split(".")[0]
                if name in DANGEROUS_MODULES:
                    self.errors.append(f"Disallowed import module: {name}")
                elif name not in ALLOWED_MODULES and not name.startswith("manim"):
                    # allow manim submodules
                    # warn but allow other modules? Here we treat unknown as warning.
                    pass
            self.generic_visit(node)

        def visit_ImportFrom(self, node):
            mod = (node.module or "").split(".")[0]
            if mod in DANGEROUS_MODULES:
                self.errors.append(f"Disallowed import-from module: {mod}")
            self.generic_visit(node)

        def visit_Call(self, node):
            # look for calls to dangerous names
            if isinstance(node.func, ast.Name):
                fname = node.func.id
                if fname in DANGEROUS_NAMES:
                    self.errors.append(f"Disallowed function call: {fname}")
            elif isinstance(node.func, ast.Attribute):
                # e.g., subprocess.run
                if isinstance(node.func.value, ast.Name):
                    base = node.func.value.id
                    if base in DANGEROUS_MODULES:
                        self.errors.append(f"Disallowed module usage: {base}.{node.func.attr}")
            self.generic_visit(node)

        def visit_Name(self, node):
            if node.id in DANGEROUS_NAMES:
                self.errors.append(f"Use of dangerous name: {node.id}")
            self.generic_visit(node)

    v = Validator()
    v.visit(tree)

    if v.errors:
        for e in v.errors:
            print("VALIDATION_ERROR:", e)
        return 4

    # passed checks
    return 0


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Usage: validate_python.py <script.py>")
        sys.exit(1)
    path = sys.argv[1]
    code = main(path)
    sys.exit(code)
