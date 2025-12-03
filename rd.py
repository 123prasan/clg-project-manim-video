from manim import *

class Rotating3DCube(ThreeDScene):
    def construct(self):
        # Set camera orientation
        self.set_camera_orientation(phi=75 * DEGREES, theta=30 * DEGREES)
        
        # Create a 3D cube
        cube = Cube(side_length=2, fill_color=BLUE, fill_opacity=0.8, stroke_color=WHITE)
        
        # Add the cube to the scene
        self.add(cube)
        
        # Add axes for reference (optional)
        axes = ThreeDAxes()
        self.add(axes)
        
        # Rotate the cube around multiple axes
        self.play(Rotate(cube, angle=2*PI, axis=UP, run_time=4))
        self.play(Rotate(cube, angle=2*PI, axis=RIGHT, run_time=4))
        self.play(Rotate(cube, angle=2*PI, axis=OUT, run_time=4))
        
        # Continuous rotation animation
        self.play(
            cube.animate.rotate(2*PI, axis=UP + RIGHT + OUT),
            run_time=6,
            rate_func=linear
        )

# Alternative simpler version with continuous rotation
class SimpleRotatingCube(ThreeDScene):
    def construct(self):
        # Set camera orientation
        self.set_camera_orientation(phi=75 * DEGREES, theta=30 * DEGREES)
        
        # Create a 3D cube
        cube = Cube(side_length=2, fill_color=RED, fill_opacity=0.6)
        cube.set_stroke(color=WHITE, width=2)
        
        # Add axes (optional)
        axes = ThreeDAxes()
        
        # Add everything to scene
        self.add(cube, axes)
        
        # Animate continuous rotation
        self.begin_ambient_camera_rotation(rate=0.5)  # Optional: rotate camera too
        self.play(
            Rotate(
                cube, 
                angle=6*PI,  # Rotate 3 full revolutions
                axis=UP + RIGHT + OUT,  # Diagonal axis
                run_time=12,
                rate_func=linear
            )
        )
        self.stop_ambient_camera_rotation()

# Version with colored faces
class ColoredRotatingCube(ThreeDScene):
    def construct(self):
        self.set_camera_orientation(phi=75 * DEGREES, theta=30 * DEGREES)
        
        # Create cube with different colored faces
        cube = Cube(side_length=2)
        
        # Color each face differently
        colors = [RED, GREEN, BLUE, YELLOW, PURPLE, ORANGE]
        for face, color in zip(cube, colors):
            face.set_fill(color, opacity=0.7)
            face.set_stroke(WHITE, width=2)
        
        self.add(cube)
        
        # Smooth rotation animation
        self.play(
            cube.animate.rotate(4*PI, axis=UP),
            cube.animate.rotate(2*PI, axis=RIGHT),
            run_time=8,
            rate_func=linear
        )

# To run any of these, save as a .py file and execute with:
# manim -pql filename.py ClassName
# For higher quality: manim -pqh filename.py ClassName