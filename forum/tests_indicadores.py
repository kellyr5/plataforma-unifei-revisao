"""
Testes dos indicadores da coordenação.

Os cenários fixam as datas dos posts, porque o que se testa aqui é a conta:
em que semana cada dúvida cai, quanto tempo levou a primeira resposta e quem
a deu.
"""

from datetime import timedelta

from django.urls import reverse
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase

from config.testing import (
    criar_curso,
    criar_disciplina,
    criar_resposta,
    criar_topico,
    criar_usuario,
    vincular,
)
from forum.models import Post

URL = reverse('indicadores-coordenacao')


def datar(post, quando):
    """created_at é auto_now_add; update() contorna isso nos testes."""
    Post.objects.filter(pk=post.pk).update(created_at=quando)
    post.refresh_from_db()
    return post


class IndicadoresCoordenacaoTests(APITestCase):

    def setUp(self):
        self.curso = criar_curso()
        self.disciplina = criar_disciplina(curso=self.curso)
        self.coordenacao = criar_usuario(nome='Coordenação', admin=True)
        self.coordenacao.curso_coordenado = self.curso
        self.coordenacao.save()

        self.aluno = criar_usuario(nome='Aluna')
        self.colega = criar_usuario(nome='Colega')
        self.professor = criar_usuario(nome='Professor')
        self.monitor = criar_usuario(nome='Monitora')
        vincular(self.professor, self.disciplina, 'professor')
        vincular(self.monitor, self.disciplina, 'monitor')

        self.agora = timezone.now()

    def _topico(self, dias_atras, titulo='Dúvida'):
        topico = criar_topico(self.aluno, self.disciplina, titulo=titulo)
        return datar(topico, self.agora - timedelta(days=dias_atras))

    def _responder(self, topico, autor, horas_depois, melhor=False):
        resposta = criar_resposta(autor, topico)
        datar(resposta, topico.created_at + timedelta(hours=horas_depois))
        if melhor:
            Post.objects.filter(pk=resposta.pk).update(e_melhor=True)
        return resposta

    def test_aluno_nao_acessa(self):
        self.client.force_authenticate(user=self.aluno)
        resposta = self.client.get(URL)
        self.assertEqual(resposta.status_code, status.HTTP_403_FORBIDDEN)

    def test_funil_mediana_e_quem_responde(self):
        t1 = self._topico(1)
        t2 = self._topico(2)
        t3 = self._topico(3)
        self._topico(4)  # sem resposta

        self._responder(t1, self.professor, horas_depois=2, melhor=True)
        self._responder(t2, self.monitor, horas_depois=10)
        self._responder(t3, self.colega, horas_depois=30)

        self.client.force_authenticate(user=self.coordenacao)
        dados = self.client.get(URL, {'semanas': 4}).data

        resumo = dados['resumo']
        self.assertEqual(resumo['duvidas'], 4)
        self.assertEqual(resumo['respondidas'], 3)
        self.assertEqual(resumo['com_melhor_resposta'], 1)
        self.assertEqual(resumo['taxa_resposta'], 0.75)
        self.assertEqual(resumo['taxa_resposta_24h'], 0.5)
        # Mediana de 2 h, 10 h e 30 h é 10 h; a média seria 14 h.
        self.assertEqual(resumo['mediana_horas_primeira_resposta'], 10.0)

        self.assertEqual([e['total'] for e in dados['funil']], [4, 3, 1])

        papeis = {p['papel']: p['total'] for p in dados['quem_responde']}
        self.assertEqual(papeis, {'professor': 1, 'monitor': 1, 'aluno': 1, 'autor': 0})

    def test_primeira_resposta_e_a_mais_antiga(self):
        topico = self._topico(1)
        self._responder(topico, self.professor, horas_depois=20)
        self._responder(topico, self.monitor, horas_depois=3)

        self.client.force_authenticate(user=self.coordenacao)
        dados = self.client.get(URL, {'semanas': 4}).data

        self.assertEqual(dados['resumo']['mediana_horas_primeira_resposta'], 3.0)
        papeis = {p['papel']: p['total'] for p in dados['quem_responde']}
        self.assertEqual(papeis['monitor'], 1)
        self.assertEqual(papeis['professor'], 0)

    def test_periodo_anterior_e_serie_semanal(self):
        self._topico(1)
        self._topico(40)  # cai no período anterior quando semanas=4

        self.client.force_authenticate(user=self.coordenacao)
        dados = self.client.get(URL, {'semanas': 4}).data

        self.assertEqual(dados['resumo']['duvidas'], 1)
        self.assertEqual(dados['resumo']['anterior']['duvidas'], 1)
        self.assertEqual(len(dados['semanal']), 4)
        self.assertEqual(sum(s['duvidas'] for s in dados['semanal']), 1)

    def test_outro_curso_fica_de_fora(self):
        outro = criar_disciplina(codigo='ECO001', nome='Cálculo', curso=criar_curso('ECO', 'Engenharia'))
        datar(criar_topico(self.aluno, outro), self.agora - timedelta(days=1))
        self._topico(1)

        self.client.force_authenticate(user=self.coordenacao)
        dados = self.client.get(URL, {'semanas': 4}).data
        self.assertEqual(dados['resumo']['duvidas'], 1)

    def test_semanas_invalidas_usam_o_padrao(self):
        self.client.force_authenticate(user=self.coordenacao)
        dados = self.client.get(URL, {'semanas': 'abc'}).data
        self.assertEqual(dados['periodo']['semanas'], 12)
        self.assertEqual(len(dados['semanal']), 12)
