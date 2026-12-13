---
status: accepted
date: 2026-12-13
---

# qwen3:8b como modelo de producción

El modelo de chat de producción pasa de `gemma3:12b` a `qwen3:8b`. La matriz de generación con el Conjunto de referencia de 20 preguntas (`reports/evaluations/2026-12-12-230026-f737f99`) dio 14/20 a gemma3:12b y 19/20 a qwen3:8b, con una latencia media parecida (10,5 s frente a 12,1 s en un portátil). Los fallos de gemma3:12b no eran de redacción: atribuyó al curso de Videojuegos las 430 horas del curso de Python, una respuesta falsa con cita, y respondió sobre el seguro escolar a una pregunta sobre un seguro que no existe en el corpus. qwen3:8b rechazó ambas correctamente las tres veces.

## Considered Options

- **Mantener gemma3:12b y corregirlo con el prompt.** Descartada: una regla explícita contra responder a temas parecidos (prompt v2) no cambió ninguna de sus tres repeticiones, y no hay palanca de prompt probada contra la mezcla de datos entre Fuentes.
- **qwen3:14b.** Descartada: el mismo 19/20 que qwen3:8b con el doble de latencia y más VRAM.
- **gemma3:4b.** Descartada: 14/20, JSON inválido en varias preguntas y datos de otra Fuente (600 horas para Python).

## Consequences

- `OLLAMA_CHAT_MODEL` cambia en `.env` del servidor, `.env.example`, el valor por defecto del esquema y `compose.yaml`. `model-init` descarga qwen3:8b en el siguiente despliegue; gemma3:12b queda en el volumen hasta que se borre a mano.
- qwen3 razona antes de responder, por eso emite unas dos veces más tokens de salida que gemma3:12b. Cabe holgadamente en `GENERATION_TIMEOUT_MS` y en la VRAM de la L40S, pero las 4 generaciones simultáneas tardarán algo más.
- La matriz no cambia: sigue comparando los cuatro modelos y solo el de producción puede bloquear un despliegue. Si una regresión vuelve a favorecer a otro modelo, la decisión se revisa con un informe nuevo, no con una impresión.
