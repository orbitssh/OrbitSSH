package com.orbitssh.mobile.emergency

import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException

internal class InvalidPersonalProjection : Exception("Invalid personal emergency host projection")

internal fun requireProjection(ok: Boolean) {
    if (!ok) throw InvalidPersonalProjection()
}

/** A bounded reader for the exact, nonrecursive protocol schemas. */
internal class ProjectionJson(private val input: CharSequence) {
    private var position = 0

    fun fields(read: (String) -> Unit) {
        expect('{')
        if (take('}')) return
        val used = HashSet<String>()
        do {
            val name = string(32)
            requireProjection(used.add(name))
            expect(':')
            read(name)
        } while (take(','))
        expect('}')
    }

    fun items(limit: Int, read: () -> Unit) {
        expect('[')
        if (take(']')) return
        var count = 0
        do {
            requireProjection(++count <= limit)
            read()
        } while (take(','))
        expect(']')
    }

    fun positiveInteger(): Int = positiveLong().also { requireProjection(it <= Int.MAX_VALUE) }.toInt()

    fun positiveLong(): Long {
        whitespace()
        requireProjection(position < input.length && input[position] in '1'..'9')
        var number = 0L
        while (position < input.length && input[position] in '0'..'9') {
            val digit = input[position++] - '0'
            requireProjection(number <= (Long.MAX_VALUE - digit) / 10)
            number = number * 10 + digit
        }
        return number
    }

    fun string(limit: Int): String {
        expect('"')
        val output = StringBuilder()
        while (true) {
            val ch = next()
            if (ch == '"') {
                requireProjection(hasValidSurrogates(output))
                return output.toString()
            }
            requireProjection(output.length < limit && ch >= '\u0020')
            output.append(if (ch == '\\') escaped() else ch)
        }
    }

    fun finish() {
        whitespace()
        requireProjection(position == input.length)
    }

    private fun whitespace() {
        while (position < input.length && input[position] in " \t\n\r") position++
    }

    private fun take(ch: Char): Boolean {
        whitespace()
        if (position == input.length || input[position] != ch) return false
        position++
        return true
    }

    private fun expect(ch: Char) = requireProjection(take(ch))

    private fun next(): Char {
        requireProjection(position < input.length)
        return input[position++]
    }

    private fun escaped(): Char = when (val ch = next()) {
        '"', '\\', '/' -> ch
        'b' -> '\b'
        'f' -> '\u000c'
        'n' -> '\n'
        'r' -> '\r'
        't' -> '\t'
        'u' -> {
            var code = 0
            repeat(4) {
                val digit = when (val hex = next()) {
                    in '0'..'9' -> hex - '0'
                    in 'a'..'f' -> hex - 'a' + 10
                    in 'A'..'F' -> hex - 'A' + 10
                    else -> throw InvalidPersonalProjection()
                }
                code = (code shl 4) or digit
            }
            code.toChar()
        }
        else -> throw InvalidPersonalProjection()
    }
}

internal fun hasValidSurrogates(value: CharSequence): Boolean {
    var i = 0
    while (i < value.length) {
        val ch = value[i++]
        if (Character.isHighSurrogate(ch)) {
            if (i == value.length || !Character.isLowSurrogate(value[i++])) return false
        } else if (Character.isLowSurrogate(ch)) return false
    }
    return true
}

internal fun <T> readProjectionJson(bytes: ByteArray, read: (ProjectionJson) -> T): T {
    val chars = try {
        Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes))
    } catch (_: CharacterCodingException) {
        throw InvalidPersonalProjection()
    }
    return try {
        val json = ProjectionJson(chars)
        val value = read(json)
        json.finish()
        value
    } finally {
        if (chars.hasArray()) chars.array().fill('\u0000')
    }
}
