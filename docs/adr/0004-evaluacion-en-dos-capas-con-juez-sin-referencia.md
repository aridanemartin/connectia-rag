---
status: accepted
date: 2026-12-12
---

# Evaluación en dos capas con juez sin referencia

La evaluación deja de ser una suite única con modelos falsos y pasa a tres capas con garantías distintas. La recuperación se mide con una instantánea de vectores reales grabada y commiteada, que se reproduce en CI sin Ollama. La generación se mide con el modelo real, tres repeticiones y dos dictámenes obligatorios: hechos requeridos con guardas deterministas, y un juez sin referencia que solo ve la pregunta, el contexto recuperado y la respuesta. El modelo falso sobrevive únicamente como inyector de fallos en unit y e2e. El motivo es de diagnóstico: con una sola aserción end-to-end, un rojo no distingue si falló la recuperación, la generación o el juez, y con los embeddings léxicos del fake no se medía ni la semántica de la recuperación ni la calidad de la respuesta.

## Considered Options

- **Mantener el arnés actual con Ollama falso.** Descartada: sus embeddings son bolsa de palabras y su chat devuelve respuestas escritas a mano, así que el verde demostraba que el pipeline estaba cableado, no que el RAG acertara.
- **Ejecutar el modelo de embeddings real en cada pasada de CI.** Descartada: obliga a descargar el modelo en el runner, añade minutos y no es determinista entre máquinas. La instantánea grabada conserva los vectores reales sin ese coste.
- **Un juez con la respuesta esperada, como en el proyecto de referencia.** Descartada: penaliza respuestas correctas por omitir hechos que la pregunta no pedía y obliga a mantener un segundo conjunto de respuestas corregidas. Sin referencia, el juez mide fidelidad y relevancia, y la corrección factual la cubren los hechos requeridos.
- **Gate por los cuatro modelos de la matriz.** Descartada: un modelo pequeño fallando preguntas es el resultado del experimento, no una regresión. Solo el modelo de producción bloquea el despliegue.
- **Una plataforma externa de evaluación.** Descartada: rompe el autohospedaje y añade un servicio que mantener.

## Consequences

- El Conjunto de referencia ya no guarda respuestas esperadas en prosa: guarda hechos requeridos, Fuente y sección. Eso elimina la deriva de las respuestas esperadas y el sesgo de juez que obligó al proyecto de referencia a crear un segundo conjunto de casos.
- Aparece un artefacto binario (`fixtures/evaluations/embeddings/`) que hay que re-grabar cuando cambian las fixtures, el chunker o el modelo de embeddings. Tres guardas de CI detectan el desfase y nombran el comando de re-grabado.
- La capa de generación no puede bloquear una PR: necesita modelos reales, tarda y no es determinista. Bloquea el despliegue, atada al `gitSha` que se va a servir.
- La capa de recuperación pasa a ser un gate de CI, pero mide el ranking con los vectores de una ejecución real grabada, no con los que produzca la máquina que corre el test.
- El juez es un modelo más que hay que descargar, fijar y versionar (`JUDGE_MODEL`, `JUDGE_PROMPT_VERSION`). Cambiarlo cambia el gate, así que el informe lo registra y la comparación entre informes se niega cuando difiere.
- Los informes se commitean: un JSON por ejecución con los cuatro modelos y un markdown generado. La matriz es informativa; solo el modelo de producción decide si se despliega.
