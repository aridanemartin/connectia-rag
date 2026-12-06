# Presentaciones

Presentaciones interactivas en HTML autocontenido: no tienen dependencias
externas y funcionan sin conexión. Ábrelas directamente en el navegador.

| Fichero | Contenido |
|---|---|
| [`rag-end-to-end.html`](rag-end-to-end.html) | El RAG de extremo a extremo: mapa interactivo de piezas y diagrama de secuencia animado; después, alta de Fuentes por URL, descarga segura, extracción, chunking, activación de Versiones, audiencias, recuperación, generación, validación y citas. |
| [`qdrant.html`](qdrant.html) | Qdrant en Connectia: embeddings, similitud coseno, anatomía de un punto, la colección, búsqueda con filtro por `versionId`, HNSW, ciclo de vida de los puntos y operación. |
| [`servidor-gpu.html`](servidor-gpu.html) | El servidor del RAG para alumnado de primer año: cliente y servidor, máquina virtual e IsardVDI, CPU/RAM/GPU, Linux y `sudo`, permisos, SSH y claves, IP y DNS, puertos, HTTP, HTTPS y Let's Encrypt, proxy inverso y SNI, el prefijo `/rag`, `apt` y el driver de NVIDIA, Docker, Compose, volúmenes, la GPU en contenedores, Ollama y la VRAM, concurrencia, `.env`, tokens y audiencias, el viaje completo de una pregunta, diagnóstico de errores y glosario. Incluye los tres errores reales del primer despliegue. |

Navegación: `←` / `→`, `Inicio` / `Fin`, `M` abre el índice, `T` cambia el
tema. Se puede enlazar una diapositiva concreta con `#n` (por ejemplo,
`qdrant.html#7`).

Los datos de las demos de `rag-end-to-end.html` y `qdrant.html` son reales y se tomaron del sistema el 30/11/2026: los
chunks del curso de Python, los 37 vectores de la colección, las similitudes de
cinco preguntas de ejemplo y los tiempos medidos. Si cambian las Fuentes,
quedarán desactualizados; las explicaciones siguen siendo válidas mientras no
cambie el código citado en cada diapositiva.

Los datos de `servidor-gpu.html` (direcciones, versiones, VRAM y tiempos) se
midieron en el servidor de IsardVDI el 06/12/2026. Ver también
[`docs/operations/isardvdi-gpu.md`](../operations/isardvdi-gpu.md).
