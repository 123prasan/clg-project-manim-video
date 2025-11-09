import subprocess, sys, re, os

user_code_file = "user_code.py"

if not os.path.exists(user_code_file):
    print("Error: user_code.py not found")
    sys.exit(1)

# Ensure output directory exists
output_dir = os.path.join("public", "videos")
os.makedirs(output_dir, exist_ok=True)

# Define output video name
output_name = "output_video.mp4"

# Run Manim with a fixed output directory and file name
process = subprocess.Popen(
    [
        "manim",
        user_code_file,
        "-ql",  # low quality
        "-o", output_name,  # output filename
        "--media_dir", output_dir  # save video directly to /public/videos
    ],
    stdout=subprocess.PIPE,
    stderr=subprocess.STDOUT,
    text=True,
    bufsize=1
)

for line in process.stdout:
    sys.stdout.write(line)
    sys.stdout.flush()

    match = re.search(r"Writing frame (\d+)/(\d+)", line)
    if match:
        current = int(match.group(1))
        total = int(match.group(2))
        percent = (current / total) * 100
        print(f"PROGRESS:{percent:.2f}")

process.wait()
print("PROGRESS:100")
