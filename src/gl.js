export class Program {

    #gl;
    /**
     * @param {WebGL2RenderingContext} gl 
     * @param {string} vertexShaderSrc 
     * @param {string} fragmentShaderSrc 
     */
    constructor(gl, vertexShaderSrc, fragmentShaderSrc) {
        var vertexShader = gl.createShader(gl.VERTEX_SHADER);
        gl.shaderSource(vertexShader, vertexShaderSrc);
        gl.compileShader(vertexShader);
        if (!gl.getShaderParameter(vertexShader, gl.COMPILE_STATUS))
            throw "vertex shader compilation failed: " + gl.getShaderInfoLog(vertexShader);

        var fragmentShader = gl.createShader(gl.FRAGMENT_SHADER);
        gl.shaderSource(fragmentShader, fragmentShaderSrc);
        gl.compileShader(fragmentShader);
        if (!gl.getShaderParameter(fragmentShader, gl.COMPILE_STATUS))
            throw "fragment shader compilation failed: " + gl.getShaderInfoLog(fragmentShader);

        var program = gl.createProgram();
        gl.attachShader(program, vertexShader);
        gl.attachShader(program, fragmentShader);
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS))
            throw "program linkage failed: " + gl.getProgramInfoLog(program);

        this.program = program;
        this.#gl = gl;
    }

    getAttribLocation(name) {
        return this.#gl.getAttribLocation(this.program, name);
    }

    getUniformLocation(name) {
        return this.#gl.getUniformLocation(this.program, name);
    }

    use() {
        this.#gl.useProgram(this.program);
    }
}

/**
 * A shader variant's source: compiled as its own program, so features that are off cost nothing and constants fold.
 * true adds `#define name` after the #version line (for #ifdef), undefined leaves it out. Numbers (float literals) and
 * arrays of 2..4 numbers (vecN) replace the tag with the name in a comment and the placeholder after it,
 * `const float LIGHT_FALLOFF = /*@LIGHT_FALLOFF*\/ 0.0;`: the source compiles as it is (an editor checks it), the values
 * only from the settings. A tag left without a value, or anything else given (false too), is an error.
 * @param {string} source
 * @param {{[name: string]: true | number | number[] | undefined}} defines
 * @param {Set<string>} [replaced] the values' names replaced in source are added to it (WorldRenderer checks that each
 *     is in one of a program's shaders)
 * @returns {string}
 */
export function withDefines(source, defines, replaced = new Set()) {
    const float = (n) => Number.isInteger(n) ? n.toFixed(1) : String(n);
    const lines = [];
    for (const [name, value] of Object.entries(defines)) {
        if (value === undefined)
            continue;
        if (value === true) {
            lines.push(`#define ${name}`);
            continue;
        }
        let literal;
        if (typeof value === "number")
            literal = float(value);
        else if (Array.isArray(value))
            literal = `vec${value.length}(${value.map(float).join(", ")})`;
        else
            throw new Error(`withDefines: ${name} is ${JSON.stringify(value)}: true, a number, an array or undefined`);
        // the tag, then the placeholder: a float literal (0.0, 1, .5f, 1e-3) or vecN(...)
        const tagged = new RegExp(String.raw`/\*@${name}\*/\s*(?:vec[234]\([^()]*\)|[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?f?)`, "g");
        source = source.replace(tagged, () => {
            replaced.add(name);
            return literal;
        });
    }
    const left = [...new Set(Array.from(source.matchAll(/\/\*@(\w+)\*\//g), m => m[1]))];
    if (left.length > 0)
        throw new Error(`withDefines: no value for ${left.join(", ")}`);
    const end = source.indexOf("\n");
    return source.slice(0, end + 1) + lines.join("\n") + (lines.length > 0 ? "\n" : "") + source.slice(end + 1);
}
