"""
Indicadores do curso ao longo do tempo, para a coordenação.

O painel da coordenação (PainelCoordenacaoView) responde "onde está o
problema agora", disciplina por disciplina. Este endpoint responde a pergunta
seguinte: "está melhorando?". Por isso tudo aqui é série no tempo ou
comparação com o período anterior de mesmo tamanho.

Indicadores escolhidos, e por quê:

- Funil da dúvida (publicada → respondida → com melhor resposta). A resposta
  mostra que alguém acompanhou; a melhor resposta marcada mostra que a
  dúvida foi de fato resolvida.
- Mediana, e não média, do tempo até a primeira resposta. Uma única dúvida
  esquecida nas férias puxa a média para dias e esconde que a maioria é
  respondida em horas.
- Quem dá a primeira resposta. Se quase tudo depende do professor, a
  monitoria não está funcionando; se os próprios alunos respondem, a turma
  está colaborando.
- Funil do voluntariado dos estudantes do curso, que é a outra frente da
  plataforma.
"""

from datetime import timedelta
from statistics import median

from django.db.models import Exists, OuterRef, Subquery
from django.utils import timezone
from drf_spectacular.utils import extend_schema
from rest_framework.response import Response
from rest_framework.views import APIView

from config.permissions import IsAdminOrSuperuser
from forum.models import PermissaoDisciplina, Post
from voluntariado.models import Certificado, InscricaoVoluntariado

SEMANAS_PERMITIDAS = (4, 8, 12, 26)
SEMANAS_PADRAO = 12

PAPEIS = [
    ('professor', 'Professor'),
    ('monitor', 'Monitor'),
    ('aluno', 'Outro aluno'),
    ('autor', 'O próprio autor'),
]


def _inicio_da_semana(data):
    """Segunda-feira da semana da data."""
    return data - timedelta(days=data.weekday())


def _resumo(topicos):
    """Indicadores de um conjunto de tópicos (um período)."""
    respondidos = [t for t in topicos if t['primeira_em'] is not None]
    esperas = [
        (t['primeira_em'] - t['created_at']).total_seconds() / 3600
        for t in respondidos
    ]
    em_24h = sum(1 for h in esperas if h <= 24)
    total = len(topicos)

    return {
        'duvidas': total,
        'respondidas': len(respondidos),
        'com_melhor_resposta': sum(1 for t in topicos if t['tem_melhor']),
        'taxa_resposta': round(len(respondidos) / total, 4) if total else None,
        'taxa_resposta_24h': round(em_24h / total, 4) if total else None,
        'mediana_horas_primeira_resposta': round(median(esperas), 1) if esperas else None,
        'alunos_perguntando': len({t['autor_id'] for t in topicos}),
    }


class IndicadoresCoordenacaoView(APIView):
    """
    GET /api/forum/indicadores-coordenacao/?semanas=12

    Indicadores do curso nas últimas N semanas (4, 8, 12 ou 26), com a
    comparação contra as N semanas anteriores.
    """

    permission_classes = [IsAdminOrSuperuser]

    @extend_schema(
        responses={200: dict},
        tags=['Forum'],
        summary='Indicadores do curso ao longo do tempo',
    )
    def get(self, request):
        try:
            semanas = int(request.query_params.get('semanas', SEMANAS_PADRAO))
        except ValueError:
            semanas = SEMANAS_PADRAO
        if semanas not in SEMANAS_PERMITIDAS:
            semanas = SEMANAS_PADRAO

        # Mesma regra do painel: o curso vem do vínculo de quem coordena, e
        # não da requisição. Só o superusuário, sem vínculo, escolhe o curso.
        curso_id = (
            str(request.user.curso_coordenado_id)
            if request.user.curso_coordenado_id
            else request.query_params.get('curso')
        )

        hoje = timezone.localdate()
        inicio = _inicio_da_semana(hoje) - timedelta(weeks=semanas - 1)
        inicio_anterior = inicio - timedelta(weeks=semanas)

        topicos = self._topicos(curso_id, inicio_anterior)
        atuais = [t for t in topicos if t['dia'] >= inicio]
        anteriores = [t for t in topicos if t['dia'] < inicio]

        resumo = _resumo(atuais)
        resumo['anterior'] = _resumo(anteriores)

        return Response({
            'periodo': {
                'inicio': inicio.isoformat(),
                'fim': hoje.isoformat(),
                'semanas': semanas,
            },
            'resumo': resumo,
            'funil': [
                {'etapa': 'Dúvidas publicadas', 'total': resumo['duvidas']},
                {'etapa': 'Receberam resposta', 'total': resumo['respondidas']},
                {'etapa': 'Melhor resposta marcada', 'total': resumo['com_melhor_resposta']},
            ],
            'semanal': self._semanal(atuais, inicio, semanas),
            'quem_responde': self._quem_responde(atuais),
            'voluntariado': self._voluntariado(curso_id, inicio),
        })

    # ===== Consultas =====

    @staticmethod
    def _topicos(curso_id, desde):
        """
        Tópicos do período com a primeira resposta já resolvida no banco.

        As subconsultas trazem, para cada tópico, a data e o autor da primeira
        resposta e se há melhor resposta marcada. Assim o banco devolve uma
        linha por tópico, em vez de todas as respostas para agrupar aqui.
        """
        respostas = Post.objects.filter(
            post_pai=OuterRef('pk'), deleted_at__isnull=True,
        ).order_by('created_at')

        consulta = Post.objects.filter(
            post_pai__isnull=True,
            deleted_at__isnull=True,
            disciplina__deleted_at__isnull=True,
            disciplina__optativa=False,
            created_at__date__gte=desde,
        ).annotate(
            primeira_em=Subquery(respostas.values('created_at')[:1]),
            primeiro_autor_id=Subquery(respostas.values('autor_id')[:1]),
            tem_melhor=Exists(respostas.filter(e_melhor=True)),
        )

        if curso_id:
            consulta = consulta.filter(disciplina__curso_id=curso_id)

        linhas = list(consulta.values(
            'id', 'disciplina_id', 'autor_id', 'created_at',
            'primeira_em', 'primeiro_autor_id', 'tem_melhor',
        ))
        for linha in linhas:
            linha['dia'] = timezone.localtime(linha['created_at']).date()
        return linhas

    @staticmethod
    def _semanal(topicos, inicio, semanas):
        """Uma linha por semana, inclusive as semanas sem nenhuma dúvida."""
        por_semana = {}
        for topico in topicos:
            por_semana.setdefault(_inicio_da_semana(topico['dia']), []).append(topico)

        serie = []
        for i in range(semanas):
            semana = inicio + timedelta(weeks=i)
            dados = _resumo(por_semana.get(semana, []))
            serie.append({
                'semana': semana.isoformat(),
                'duvidas': dados['duvidas'],
                'respondidas': dados['respondidas'],
                'mediana_horas_primeira_resposta': dados['mediana_horas_primeira_resposta'],
            })
        return serie

    @staticmethod
    def _quem_responde(topicos):
        """Papel de quem deu a primeira resposta, na disciplina do tópico."""
        respondidos = [t for t in topicos if t['primeiro_autor_id']]
        papeis = {
            (v['usuario_id'], v['disciplina_id']): v['papel']
            for v in PermissaoDisciplina.objects.filter(
                disciplina_id__in={t['disciplina_id'] for t in respondidos},
                ativo=True,
            ).values('usuario_id', 'disciplina_id', 'papel')
        }

        contagem = {chave: 0 for chave, _ in PAPEIS}
        for topico in respondidos:
            if topico['primeiro_autor_id'] == topico['autor_id']:
                chave = 'autor'
            else:
                papel = papeis.get((topico['primeiro_autor_id'], topico['disciplina_id']))
                chave = papel if papel in ('professor', 'monitor') else 'aluno'
            contagem[chave] += 1

        return [
            {'papel': chave, 'rotulo': rotulo, 'total': contagem[chave]}
            for chave, rotulo in PAPEIS
        ]

    @staticmethod
    def _voluntariado(curso_id, desde):
        """
        Inscrições dos estudantes do curso feitas no período.

        O estudante não guarda o curso no cadastro; pertence ao curso quem tem
        vínculo de aluno com alguma disciplina dele.
        """
        inscricoes = InscricaoVoluntariado.objects.filter(created_at__date__gte=desde)
        if curso_id:
            estudantes = PermissaoDisciplina.objects.filter(
                disciplina__curso_id=curso_id, papel='aluno', ativo=True,
            ).values('usuario_id')
            inscricoes = inscricoes.filter(estudante_id__in=estudantes)

        aprovadas = inscricoes.filter(status__in=['aprovada', 'concluida'])
        concluidas = inscricoes.filter(status='concluida')
        certificados = Certificado.objects.filter(inscricao__in=concluidas)

        return {
            'funil': [
                {'etapa': 'Inscrições', 'total': inscricoes.count()},
                {'etapa': 'Aprovadas', 'total': aprovadas.count()},
                {'etapa': 'Concluídas', 'total': concluidas.count()},
                {'etapa': 'Certificados emitidos', 'total': certificados.count()},
            ],
            'horas_certificadas': sum(certificados.values_list('horas_realizadas', flat=True)),
            'estudantes': inscricoes.values('estudante_id').distinct().count(),
        }
